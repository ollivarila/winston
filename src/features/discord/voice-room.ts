import { pipeline, type Readable } from "node:stream";
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  EndBehaviorType,
  entersState,
  joinVoiceChannel,
  NoSubscriberBehavior,
  StreamType,
  type VoiceConnection,
  VoiceConnectionStatus,
} from "@discordjs/voice";
import { Events } from "discord.js";
import OpusScript from "opusscript";
import prism from "prism-media";
import { log } from "../../shared/log.ts";
import type { Discord } from "./discord.ts";
import { HEARD_RATE, SPOKEN_RATE } from "./speech.ts";

/** Discord sends one packet per 20 ms. */
const PACKET_MS = 20;
/** Shorter sounds, such as a cough or a key press, are no speech and do not interrupt. */
const MIN_SPEECH_MS = 300;
/** Ends what someone says, also when their microphone never goes quiet. */
const MAX_SPEECH_MS = 60_000;
/** A pause this long means they are done. Longer cuts fewer people off, but every answer comes later. */
const PAUSE_MS = 800;
const JOIN_TIMEOUT_MS = 20_000;
const REJOIN_MS = 30_000;

/** Something one person said, up to a pause. */
export type Utterance = {
  readonly author: { readonly id: string; readonly username: string };
  readonly startedAt: Date;
  /** 16-bit mono PCM at `HEARD_RATE`. */
  readonly pcm: Buffer;
};

/** The voice channel as the agent sees it; Discord, or a fake in tests. */
export type VoiceRoom = {
  /** Whether there is anyone to talk to. */
  occupied(): boolean;
  listen(listener: (utterance: Utterance) => void): void;
  /**
   * Plays 16-bit mono PCM at `SPOKEN_RATE`, after what is already playing and, when someone is talking, after that.
   * Resolves at the end, with false when it did not play: someone was talking, or it lost the channel.
   */
  play(audio: Readable): Promise<boolean>;
};

/** Joins the voice channel while there are people in it, and leaves with the last one. */
export const connectVoiceRoom = async (
  { client, ready }: Pick<Discord, "client" | "ready">,
  channelId: string,
): Promise<VoiceRoom & Disposable> => {
  // Who is in the channel is known only from then on.
  await ready;
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isVoiceBased()) throw new Error(`Channel ${channelId} is not a voice channel`);
  const { guild } = channel;

  const listeners: ((utterance: Utterance) => void)[] = [];
  /** Who is being recorded, and whether it has lasted long enough to count as speech. */
  const recording = new Map<string, { speaking: boolean }>();
  const player = createAudioPlayer({
    // Synthesis may stall for a moment; by default 100 ms of that ends the playback.
    behaviors: { noSubscriber: NoSubscriberBehavior.Stop, maxMissedFrames: 5000 / PACKET_MS },
  });
  let connection: VoiceConnection | undefined;
  let rejoin: NodeJS.Timeout | undefined;
  let lastPlayback: Promise<unknown> = Promise.resolve();

  const occupied = (): boolean =>
    guild.voiceStates.cache.some(
      (state) => state.channelId === channelId && state.id !== client.user?.id && !state.member?.user.bot,
    );

  const record = (from: VoiceConnection, userId: string): void => {
    const user = client.users.cache.get(userId);
    if (recording.has(userId) || user?.bot) return;
    const state = { speaking: false };
    recording.set(userId, state);
    const startedAt = new Date();
    const decoder = new OpusScript(HEARD_RATE, 1, OpusScript.Application.VOIP);
    const frames: Buffer[] = [];
    let undecodable = 0;
    const packets = from.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: PAUSE_MS },
    });
    packets.on("data", (packet: Buffer) => {
      try {
        frames.push(Buffer.from(decoder.decode(packet)));
      } catch {
        // Expected for a moment after someone joins, while the encryption keys change.
        undecodable += 1;
        return;
      }
      const lengthMs = frames.length * PACKET_MS;
      // He keeps talking: what is said goes to the next turn, after what is playing finishes.
      if (!state.speaking && lengthMs >= MIN_SPEECH_MS) state.speaking = true;
      if (lengthMs >= MAX_SPEECH_MS) packets.destroy();
    });
    packets.on("error", (error) => log.warn("voice.receive_failed", { error }));
    packets.once("close", () => {
      recording.delete(userId);
      decoder.delete();
      if (undecodable > 0) log.warn("voice.undecodable", { packets: undecodable, decoded: frames.length });
      if (!state.speaking) return;
      const author = { id: userId, username: client.users.cache.get(userId)?.username ?? "unknown" };
      for (const listener of listeners) listener({ author, startedAt, pcm: Buffer.concat(frames) });
    });
  };

  const leave = (): void => {
    clearTimeout(rejoin);
    const left = connection;
    connection = undefined;
    if (left && left.state.status !== VoiceConnectionStatus.Destroyed) left.destroy();
  };

  const join = (): void => {
    clearTimeout(rejoin);
    const joined = joinVoiceChannel({
      channelId,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false,
    });
    connection = joined;
    const giveUp = (error: unknown): void => {
      if (connection !== joined) return;
      log.error("voice.connection_failed", { error });
      leave();
      rejoin = setTimeout(update, REJOIN_MS);
    };
    joined.on("error", (error) => log.warn("voice.connection_error", { error }));
    joined.on(VoiceConnectionStatus.Disconnected, () => {
      // It may be moving to another server, which it does by itself. Otherwise it is over.
      Promise.any([
        entersState(joined, VoiceConnectionStatus.Signalling, 5000),
        entersState(joined, VoiceConnectionStatus.Connecting, 5000),
      ]).catch(() => giveUp(new Error("Disconnected from the voice channel")));
    });
    joined.receiver.speaking.on("start", (userId) => record(joined, userId));
    joined.subscribe(player);
    entersState(joined, VoiceConnectionStatus.Ready, JOIN_TIMEOUT_MS).then(() => log.info("voice.joined"), giveUp);
  };

  const update = (): void => {
    if (!occupied()) {
      if (connection) log.info("voice.left");
      leave();
    } else if (!connection) join();
  };

  const speaking = (): boolean => [...recording.values()].some((state) => state.speaking);

  const playNow = async (audio: Readable): Promise<boolean> => {
    // Do not start talking while they are, and not over what is still playing: this waits for both.
    while (speaking() || player.state.status !== AudioPlayerStatus.Idle) {
      await new Promise((done) => setTimeout(done, PACKET_MS));
    }
    if (connection?.state.status !== VoiceConnectionStatus.Ready) {
      audio.destroy();
      throw new Error("Not connected to the voice channel");
    }
    // Discord takes Opus of any rate, so there is nothing to resample.
    const opus = new prism.opus.Encoder({
      rate: SPOKEN_RATE,
      channels: 1,
      frameSize: (SPOKEN_RATE * PACKET_MS) / 1000,
    });
    // A failure ends the playback at once, while the source has more to give; stopping it, as when leaving, does not
    // end it faster.
    let failed: unknown;
    pipeline(audio, opus, (error) => {
      if (error) failed = error;
    });
    const ended = new Promise<void>((resolve) => player.once(AudioPlayerStatus.Idle, () => resolve()));
    player.play(createAudioResource(opus, { inputType: StreamType.Opus }));
    await ended;
    if (failed && audio.readableEnded === false) throw failed;
    if (connection?.state.status !== VoiceConnectionStatus.Ready) throw new Error("Lost the voice channel");
    return true;
  };

  player.on("error", (error) => log.warn("voice.playback_failed", { error }));
  client.on(Events.VoiceStateUpdate, (_before, after) => {
    // Not for its own changes, or it would come straight back when someone disconnects it.
    if (after.id !== client.user?.id) update();
  });
  update();

  return {
    occupied,
    listen: (listener) => void listeners.push(listener),
    play: (audio) => {
      // Waiting in line, nobody else would catch its errors.
      audio.on("error", () => {});
      const playback = lastPlayback.then(() => playNow(audio));
      lastPlayback = playback.catch(() => {});
      return playback;
    },
    [Symbol.dispose]: () => {
      listeners.length = 0;
      player.stop(true);
      leave();
    },
  };
};
