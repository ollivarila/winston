import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { type AudioPlayer, type joinVoiceChannel, type VoiceConnection, VoiceReceiver } from "@discordjs/voice";
import { type Client, Collection, Events } from "discord.js";
import prism from "prism-media";
import { beforeEach, expect, it, vi } from "vitest";
import { connectVoiceRoom, type Utterance } from "./voice-room.ts";

/** Discord's side of a voice connection: the real receiver and player, without the network. */
class FakeConnection extends EventEmitter {
  state = { status: "ready" };
  receiver = new VoiceReceiver(this as unknown as VoiceConnection);
  played = 0;
  subscribe(player: AudioPlayer) {
    (player as unknown as { subscribe(connection: unknown): void }).subscribe(this);
  }
  prepareAudioPacket() {
    this.played += 1;
  }
  dispatchAudio() {}
  setSpeaking() {}
  onSubscriptionRemoved() {}
  destroy() {
    this.state = { status: "destroyed" };
  }
}

const joins = vi.hoisted((): unknown[] => []);
vi.mock("@discordjs/voice", async (original) => ({
  ...(await original<object>()),
  joinVoiceChannel: ((): unknown => {
    const connection = new FakeConnection();
    joins.push(connection);
    return connection;
  }) as unknown as typeof joinVoiceChannel,
}));
beforeEach(() => void (joins.length = 0));
const connections = joins as FakeConnection[];

const connect = async () => {
  const voiceStates = new Collection<string, object>();
  const client = Object.assign(new EventEmitter(), {
    user: { id: "winston" },
    users: { cache: new Collection([["u", { username: "someone", bot: false }]]) },
    channels: {
      fetch: async () => ({ isVoiceBased: () => true, guild: { id: "g", voiceStates: { cache: voiceStates } } }),
    },
  });
  const move = (id: string, channelId: string | null) => {
    voiceStates.set(id, { id, channelId });
    client.emit(Events.VoiceStateUpdate, {}, { id });
  };
  const room = await connectVoiceRoom({ client: client as unknown as Client, ready: Promise.resolve() }, "c");
  return { room, move };
};

const silence = (rate: number, ms: number) => Buffer.alloc((rate / 1000) * ms * 2);

/** Someone talks for `ms`, all of it arriving at once. */
const talk = async (connection: FakeConnection, ms: number) => {
  const encoder = new prism.opus.Encoder({ rate: 48_000, channels: 1, frameSize: 960 });
  encoder.end(silence(48_000, ms));
  const packets = await encoder.toArray();
  connection.receiver.speaking.emit("start", "u");
  for (const packet of packets) connection.receiver.subscriptions.get("u")?.push(packet);
};

it("joins with the first person and leaves with the last", async () => {
  const { room, move } = await connect();
  using _room = room;
  expect(connections).toHaveLength(0);
  move("u", "c");
  expect(room.occupied()).toBe(true);
  expect(connections).toHaveLength(1);
  move("u", null);
  expect(room.occupied()).toBe(false);
  expect(connections[0]?.state.status).toBe("destroyed");
  move("u", "c");
  expect(connections).toHaveLength(2);
});

it("hears what someone says up to a pause, but not short sounds or broken packets", async () => {
  const { room, move } = await connect();
  using _room = room;
  const heard: Utterance[] = [];
  room.listen((utterance) => void heard.push(utterance));
  move("u", "c");
  const [connection] = connections;
  await talk(connection!, 100);
  await new Promise((done) => setTimeout(done, 1000));
  expect(heard).toEqual([]);

  await talk(connection!, 500);
  connection!.receiver.subscriptions.get("u")?.push(Buffer.from([0xff, 0xff, 0xff]));
  await vi.waitFor(() => expect(heard).toHaveLength(1), 2000);
  expect(heard[0]?.author).toEqual({ id: "u", username: "someone" });
  expect(heard[0]?.pcm.length).toBe(silence(16_000, 500).length);
});

it("plays audio to the end, one at a time", async () => {
  const { room, move } = await connect();
  using _room = room;
  move("u", "c");
  const playing = Promise.all([1, 2].map(() => room.play(Readable.from([silence(24_000, 200)]))));
  // One after the other: about 20 packets each, none of them at once.
  expect(await playing).toEqual([true, true]);
  expect(connections[0]?.played).toBeGreaterThanOrEqual(20);
});

it("keeps talking when someone talks over it, and hears them meanwhile", async () => {
  const { room, move } = await connect();
  using _room = room;
  const heard: Utterance[] = [];
  room.listen((utterance) => void heard.push(utterance));
  move("u", "c");
  const [connection] = connections;
  const playing = room.play(Readable.from([silence(24_000, 2000)]));
  await new Promise((done) => setTimeout(done, 200));
  await talk(connection!, 500);
  // No cut: playback runs on to its end while what was said is recorded.
  expect(await playing).toBe(true);
  await vi.waitFor(() => expect(heard).toHaveLength(1), 2000);
  expect(heard[0]?.author).toEqual({ id: "u", username: "someone" });
});

it("waits for them to finish before saying the next thing", async () => {
  const { room, move } = await connect();
  using _room = room;
  move("u", "c");
  // One packet, which is not speech, then enough of it, one by one: the stream stays open meanwhile.
  const connection = connections[0]!;
  await talk(connection, 20);
  const stream = connection.receiver.subscriptions.get("u")!;
  const encoder = new prism.opus.Encoder({ rate: 48_000, channels: 1, frameSize: 960 });
  encoder.end(silence(48_000, 480));
  for (const packet of await encoder.toArray()) stream.push(packet);
  // Still talking, so nothing is played: the wait comes before any packet is prepared.
  const playing = room.play(Readable.from([silence(24_000, 200)]));
  await new Promise((done) => setTimeout(done, 300));
  expect(connection.played).toBe(0);
  await expect(playing).resolves.toBe(true);
  expect(connection.played).toBeGreaterThanOrEqual(10);
});

it("fails to play when the audio breaks off or nobody is there", async () => {
  const { room, move } = await connect();
  using _room = room;
  move("u", "c");
  const broken = async function* () {
    yield silence(24_000, 100);
    throw new Error("synthesis failed");
  };
  await expect(room.play(Readable.from(broken()))).rejects.toThrow("synthesis failed");
  move("u", null);
  await expect(room.play(Readable.from([silence(24_000, 100)]))).rejects.toThrow("Not connected");
  move("u", "c");
  await expect(room.play(Readable.from([silence(24_000, 100)]))).resolves.toBe(true);
});
