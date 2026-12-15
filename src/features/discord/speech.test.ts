import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";
import { expect, it } from "vitest";
import { createSpeech } from "./speech.ts";

/** OpenRouter, giving every request the same answer. */
const startFakeOpenRouter = async (status: number, type: string, answer: string | Buffer) => {
  const requests: { url?: string; key?: string; body: any }[] = [];
  const server = createServer(async (request, response) => {
    const body = JSON.parse((await buffer(request)).toString());
    requests.push({ url: request.url, key: request.headers.authorization, body });
    response.writeHead(status, { "content-type": type }).end(answer);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    requests,
    speech: createSpeech("secret", `http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    [Symbol.asyncDispose]: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
};

it("transcribes audio sent as a WAV file", async () => {
  await using server = await startFakeOpenRouter(200, "application/json", JSON.stringify({ text: " Hello there. " }));
  const pcm = Buffer.from([1, 2, 3, 4]);
  expect(await server.speech.transcribe(pcm)).toBe("Hello there.");
  const [request] = server.requests;
  expect(request).toMatchObject({ url: "/audio/transcriptions", key: "Bearer secret" });
  const wav = Buffer.from(request?.body.input_audio.data, "base64");
  expect(wav.toString("latin1", 0, 4)).toBe("RIFF");
  expect(wav.readUInt32LE(24)).toBe(16_000);
  expect(wav.readUInt32LE(40)).toBe(pcm.length);
  expect(wav.subarray(44)).toEqual(pcm);
});

it("transcribes an audio file in its own container without converting it", async () => {
  await using server = await startFakeOpenRouter(200, "application/json", JSON.stringify({ text: "Hi" }));
  const ogg = Buffer.from("OggS and Opus");
  expect(await server.speech.transcribe(ogg, "ogg")).toBe("Hi");
  const [request] = server.requests;
  expect(request?.body.input_audio).toEqual({ data: ogg.toString("base64"), format: "ogg" });
});

it("synthesizes text to audio", async () => {
  const pcm = Buffer.from([1, 2, 3, 4]);
  await using server = await startFakeOpenRouter(200, "audio/pcm;rate=24000;channels=1", pcm);
  expect(await buffer(await server.speech.synthesize("Hi"))).toEqual(pcm);
  expect(server.requests).toMatchObject([{ url: "/audio/speech", body: { input: "Hi", response_format: "pcm" } }]);
});

it("refuses audio it would play at the wrong speed", async () => {
  await using server = await startFakeOpenRouter(200, "audio/pcm;rate=44100;channels=1", Buffer.alloc(4));
  await expect(server.speech.synthesize("Hi")).rejects.toThrow("rate=44100");
});

it("fails with the reason when the service does", async () => {
  await using server = await startFakeOpenRouter(402, "application/json", "Insufficient credits");
  await expect(server.speech.transcribe(Buffer.alloc(2))).rejects.toThrow("402: Insufficient credits");
  await expect(server.speech.synthesize("Hi")).rejects.toThrow("402: Insufficient credits");
});
