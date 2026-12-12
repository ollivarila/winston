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
import { Client, Events, GatewayIntentBits } from "discord.js";
import { log } from "../../shared/log.ts";
import type { DiscordConfig } from "./config.ts";
import { clientSink, createPresencePublisher, describeCall, presenceFor, type PresencePublisher } from "./presence.ts";

export type Discord = AsyncDisposable & {
  readonly client: Client;
  readonly channelId: string;
  /** Whether Discord has handed over the bot's user, after which presence can be set. */
  readonly ready: Promise<unknown>;
  /** Sends the status, rate limited; ends with the connection, which also clears the status. */
  readonly presence: PresencePublisher;
};

/** What the status shows while the agent works; see `createPresenceExtension`. */
export type PresenceOptions = {
  /** Shown while nothing is running. Without it the bot just shows as online. */
  readonly idle?: string;
  /** Show the tool's command or path next to its name. */
  readonly showDetail?: boolean;
};

/** Logs in, for sending and the status. Incoming messages go to the receiver, in the Discord publisher process. */
export const connectDiscord = async ({ token, channelId }: DiscordConfig): Promise<Discord> => {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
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

/** Lets the agent post to the channel, optionally as a reply to one of its messages. */
export const createDiscordExtension = ({ client, channelId }: Pick<Discord, "client" | "channelId">): Extension => {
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

/**
 * Keeps the bot's status in step with what the agent and its subagents are doing: "Thinking…" while a generation runs,
 * the tool name while a tool call runs, and the idle text otherwise.
 *
 * Hooks only observe, and a failing presence update is logged rather than thrown: presence must never fail a run.
 * Active calls are keyed by id, so a hook rerun on a parked call's wake cannot double count, and overlapping calls that
 * finish out of order fall back to a remaining label. A call cut off by a restart leaves a stale label at worst.
 */
export const createPresenceExtension = (
  { ready, presence }: Pick<Discord, "ready" | "presence">,
  { idle, showDetail = false }: PresenceOptions = {},
): Extension => {
  const requests = new Set<AbortSignal>();
  // By call id: hooks run again on every wake of a parked call, and calls finish out of order.
  const tools = new Map<string, string>();

  const show = (): void => {
    if (tools.size > 0) presence.show(presenceFor("online", [...tools.values()].at(-1) ?? "a tool call"));
    else if (requests.size > 0) presence.show(presenceFor("online", "Thinking…"));
    else presence.show(presenceFor(idle === undefined ? "online" : "idle", idle));
  };

  // A process starting with nothing pending shows the idle status straight away instead of waiting for a first task.
  void ready.then(() => show());

  return defineExtension({
    name: "discord-presence",
    hooks: [
      hook(GenerationTask, {
        // The signal aborts when the request's phase ends, answered or not.
        beforeRequest: (_request, _api, { abortSignal }) => {
          // Already aborted: the event below would never come.
          if (abortSignal === undefined || abortSignal.aborted) return undefined;
          requests.add(abortSignal);
          abortSignal.addEventListener(
            "abort",
            () => {
              requests.delete(abortSignal);
              show();
            },
            { once: true },
          );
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
