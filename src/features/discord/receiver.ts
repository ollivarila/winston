import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type APIMessage, Client, Events, GatewayIntentBits, PresenceUpdateStatus, Routes } from "discord.js";
import type { EventPublisher, WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import type { DiscordConfig } from "./config.ts";
import type { Speech } from "./speech.ts";
import { type AudioAttachment, withVoiceMessage } from "./voice-message.ts";

const PAGE = 100;

/** The parts of a Discord message the receiver reads. */
export type ChannelMessage = Pick<APIMessage, "id" | "channel_id" | "timestamp" | "content"> & {
  readonly author: Pick<APIMessage["author"], "id" | "username" | "bot">;
  readonly attachments: readonly Pick<
    APIMessage["attachments"][number],
    "filename" | "url" | "content_type" | "size" | "duration_secs"
  >[];
};

/** The channel as the receiver sees it; Discord, or a fake in tests. */
export type ChannelFeed = {
  /** Reads the channel: the newest messages, or with `after` the ones that directly follow that id, in any order. */
  readonly fetch: (query: { after?: string; limit: number }) => Promise<readonly ChannelMessage[]>;
  /** Calls `listener` when there may be new messages: one was posted, or the connection is back after a gap. */
  subscribe(listener: () => void): void;
};

/**
 * The Discord publisher's own connection; needs the privileged Message Content intent enabled for the bot in the
 * Discord developer portal. It is invisible, since the bot's status belongs to the agent's connection.
 */
export const connectDiscordFeed = async ({
  token,
  channelId,
}: DiscordConfig): Promise<ChannelFeed & AsyncDisposable> => {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    presence: { status: PresenceUpdateStatus.Invisible },
  });
  client.on(Events.Error, (error) => log.error("discord.connection_failed", { error }));
  await client.login(token);
  return {
    fetch: async ({ after, limit }) => {
      const query = new URLSearchParams({ limit: String(limit), ...(after === undefined ? {} : { after }) });
      return (await client.rest.get(Routes.channelMessages(channelId), { query })) as APIMessage[];
    },
    subscribe: (listener) => {
      client.on(Events.MessageCreate, (message) => {
        if (message.channelId === channelId) listener();
      });
      client.on(Events.ShardReady, () => listener());
      client.on(Events.ShardResume, () => listener());
    },
    [Symbol.asyncDispose]: () => client.destroy(),
  };
};

/** Where the receiver keeps its position; per channel, so switching channels starts afresh. */
export const discordCursorPath = (dataDir: string, channelId: string): string =>
  join(dataDir, "discord", `${channelId}.cursor`);

/**
 * Producer: publishes messages posted in the channel as `discord.message` events, oldest first. Messages from bots are
 * skipped. The feed only says when to look: messages are always read from the channel, starting after the last handled
 * one, whose id is kept in `cursorPath`. So messages posted while this process, the connection or the agent was down
 * are published later. The very first run starts at the newest message. With `speech`, a voice message is published as
 * what it says. Disposing stops publishing.
 */
export const startDiscordReceiver = (
  feed: ChannelFeed,
  publisher: EventPublisher,
  cursorPath: string,
  { retryMs = 10_000, speech, fetchAudio }: ReceiverOptions = {},
): Disposable => {
  let cursor: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let running = false;
  /** Something may have been posted since the current run last looked. */
  let wanted = false;
  // Read one at a time, at its turn, so the events stay in order.
  const toPublish = (message: ChannelMessage): Promise<Message> =>
    speech === undefined
      ? Promise.resolve({
          content: message.content,
          attachments: message.attachments.map(({ filename, url }) => ({ name: filename, url })),
        })
      : voiceEvent(message, speech, fetchAudio ?? fetch);

  const moveTo = async (id: string): Promise<void> => {
    // Renamed into place, so a crash never leaves a half-written cursor.
    await writeFile(`${cursorPath}.tmp`, id);
    await rename(`${cursorPath}.tmp`, cursorPath);
    cursor = id;
  };

  const start = async (): Promise<string> => {
    const [newest] = await feed.fetch({ limit: 1 });
    // Discord answers with an empty list, not an error, when the permission is missing.
    if (!newest) log.error("discord.no_messages", { reason: "Empty channel, or no Read Message History permission" });
    await mkdir(dirname(cursorPath), { recursive: true });
    const saved = await readFile(cursorPath, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    const from = saved ?? newest?.id ?? "0";
    await moveTo(from);
    return from;
  };

  const publishNew = async (): Promise<void> => {
    if (stopped) return;
    let after = cursor ?? (await start());
    for (let more = true; more;) {
      const page = await feed.fetch({ after, limit: PAGE });
      const messages = page.toSorted((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
      for (const message of messages) {
        if (stopped) return;
        // A failure ends the run here; the retry starts again from this message, which keeps the order.
        if (!message.author.bot) await publisher.publish(toEvent(message, await toPublish(message)));
        await moveTo(message.id);
        after = message.id;
      }
      more = page.length === PAGE;
    }
  };

  const wake = async (): Promise<void> => {
    wanted = true;
    if (running) return;
    running = true;
    clearTimeout(timer);
    try {
      while (wanted) {
        wanted = false;
        await publishNew();
      }
    } catch (error) {
      log.error("discord.publish_failed", { error });
      if (!stopped) timer = setTimeout(wake, retryMs);
    } finally {
      running = false;
    }
  };
  feed.subscribe(() => void wake());
  // Catch up on what was posted before the feed was connected.
  void wake();

  return {
    [Symbol.dispose]: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
};

type ReceiverOptions = {
  /** Retry delay after a failure. */
  readonly retryMs?: number;
  /** Turns a voice message into what it says. Without it, only the attachment is passed on. */
  readonly speech?: Pick<Speech, "transcribe">;
  readonly fetchAudio?: typeof fetch;
};

/** What the agent is told about a message, before it is wrapped in the event. */
type Message = {
  readonly content: string;
  /** Listed by name when the URL is left out, for audio that was read: its URL carries a signature. */
  readonly attachments: readonly { readonly name: string; readonly url?: string }[];
};

const toEvent = (message: ChannelMessage, { content, attachments }: Message): WinstonEvent => ({
  id: message.id,
  source: "discord",
  type: "discord.message",
  time: new Date(message.timestamp).toISOString(),
  data: {
    channelId: message.channel_id,
    author: { id: message.author.id, username: message.author.username },
    content,
    attachments: [...attachments],
  },
});

/** The same event, with the audio attachment replaced by its transcript or by why it has none. */
const voiceEvent = async (
  message: ChannelMessage,
  speech: Pick<Speech, "transcribe">,
  fetchAudio: typeof fetch,
): Promise<Message> => {
  const attachments: AudioAttachment[] = message.attachments.map(
    ({ filename, url, content_type, size, duration_secs }) => ({
      name: filename,
      url,
      ...(content_type === null ? {} : { contentType: content_type }),
      ...(size === undefined ? {} : { size }),
      ...(duration_secs === undefined ? {} : { durationSecs: duration_secs }),
    }),
  );
  return withVoiceMessage({ content: message.content, attachments }, speech, fetchAudio);
};
