import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";

const TtsModel = {
  ElevenLabs: "elevenlabs/eleven-v4-turbo",
  Gemini: "google/gemini-3.8-flash-lite-tts",
};

const TtsVoice = {
  Gemini: "Charon",
  ElevenLabs: "liam",
};

const STT_MODEL = "openai/whisper-large-v3-turbo";
const TTS_MODEL = TtsModel.ElevenLabs;
const TTS_VOICE = TtsVoice.ElevenLabs;
const TTS_INSTRUCTIONS = "Speak like a calm, friendly colleague on a call, at a brisk pace.";
const TIMEOUT_MS = 20_000;

/** Sample rates in Hz. All audio here is 16-bit little-endian mono PCM. */
export const HEARD_RATE = 16_000;
export const SPOKEN_RATE = 24_000;

/** Turns speech into text and back. Both throw when the service fails. */
export type Speech = {
  /**
   * `audio` is 16-bit mono PCM at `HEARD_RATE` and is sent as a WAV file, or, with `format`, a file in that container
   * as it is (e.g. `ogg` from a voice message): the service decodes it, so nothing has to convert it here. Empty when
   * there are no words in it.
   */
  transcribe(audio: Buffer, format?: AudioFormat): Promise<string>;
  /** Resolves when the audio, at `SPOKEN_RATE`, starts to arrive. */
  synthesize(text: string, signal?: AbortSignal): Promise<Readable>;
};

/** Audio containers the service takes; the bytes have to be in the one named. */
export type AudioFormat = "wav" | "mp3" | "flac" | "m4a" | "ogg" | "webm" | "aac";

export const createSpeech = (apiKey: string, baseUrl = "https://openrouter.ai/api/v1"): Speech => {
  const post = async (path: string, body: unknown, signal?: AbortSignal): Promise<Response> => {
    // Limits the wait for an answer only: the audio is read as slowly as it is played.
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new Error(`${path} timed out`)), TIMEOUT_MS);
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
      });
      if (!response.ok)
        throw new Error(`${path} answered ${response.status}: ${(await response.text()).slice(0, 500)}`);
      return response;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    transcribe: async (audio, format) => {
      const response = await post("/audio/transcriptions", {
        model: STT_MODEL,
        input_audio: {
          data: (format === undefined ? toWav(audio) : audio).toString("base64"),
          format: format ?? "wav",
        },
      });
      const { text } = (await response.json()) as { text?: unknown };
      if (typeof text !== "string") throw new Error("/audio/transcriptions answered without a text");
      return text.trim();
    },
    synthesize: async (text, signal) => {
      const response = await post(
        "/audio/speech",
        {
          model: TTS_MODEL,
          voice: TTS_VOICE,
          instructions: TTS_INSTRUCTIONS,
          input: text,
          response_format: "pcm",
        },
        signal,
      );
      const type = response.headers.get("content-type") ?? "";
      const rate = /rate=(\d+)/.exec(type)?.[1];
      // At another rate it would play too fast or too slow.
      if (!response.body || !type.startsWith("audio/pcm") || (rate !== undefined && Number(rate) !== SPOKEN_RATE)) {
        await response.body?.cancel();
        throw new Error(`/audio/speech answered with ${type || "no audio"}`);
      }
      return Readable.fromWeb(response.body as ReadableStream);
    },
  };
};

const toWav = (pcm: Buffer): Buffer => {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); // size of the format block
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // channels
  header.writeUInt32LE(HEARD_RATE, 24);
  header.writeUInt32LE(HEARD_RATE * 2, 28); // bytes per second
  header.writeUInt16LE(2, 32); // bytes per sample
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
};
