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
import { clientSink, createPresencePublisher, describeCall, presenceFor, type PresencePublisher } from "./presence.ts";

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
  /** Whether Discord has handed over the bot's user, after which presence can be set. */
  readonly ready: Promise<unknown>;
  /** Sends the status, rate limited; ends with the connection, which also clears the status. */
  readonly presence: PresencePublisher;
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
  const ready = new Promise<void>((resolve) =>
    client.once(Events.ClientReady, (readyClient) => {
      log.info("discord.ready", { user: readyClient.user.tag });
      resolve();
    }),
  );
  const presence = createPresencePublisher(clientSink(client));
  await client.login(token);
  return {
    client,
    channelId,
    ready,
    presence,
    // The status goes with the connection, so it is cleared here rather than by the caller.
    [Symbol.asyncDispose]: async () => {
      presence.dispose();
      await Promise.resolve()
        .then(() => client.user?.setPresence({ status: "online", activities: [] }))
        .catch((error: unknown) => log.warn("discord.presence_failed", { error }));
      client.destroy();
    },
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
 * Active calls are keyed by id, so a hook rerun on a parked call's wake cannot double count, and overlapping calls that
 * finish out of order fall back to a remaining label. A call cut off by a restart leaves a stale label at worst.
 */
export const createDiscordExtension = (
  { client, channelId, ready, presence }: Discord,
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
  // By task id and call id: hooks run again on every wake of a parked call, and calls finish out of order.
  const generations = new Set<string | number>();
  const tools = new Map<string, string>();

  const show = (): void => {
    if (tools.size > 0) presence.show(presenceFor("online", [...tools.values()].at(-1) ?? "a tool call"));
    else if (generations.size > 0) presence.show(presenceFor("online", "Thinking…"));
    else presence.show(presenceFor(idle === undefined ? "online" : "idle", idle));
  };

  // A process starting with nothing pending shows the idle status straight away instead of waiting for a first task.
  void ready.then(() => show());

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
        // Runs again for every request attempt; adding to the set is idempotent.
        beforeRequest: (_request, api) => {
          generations.add(api.taskId);
          show();
          return undefined;
        },
        afterResponse: (_message, api) => {
          generations.delete(api.taskId);
          show();
          return undefined;
        },
      }),
      hook(ToolTask, {
        beforeTool: (call) => {
          tools.set(call.id, describeCall(call.name, call.arguments, showDetail));
          show();
          return undefined;
        },
        afterTool: (call) => {
          tools.delete(call.id);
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
