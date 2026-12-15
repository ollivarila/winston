import { expect, it, vi } from "vitest";
import { audioFormat, withVoiceMessage } from "./voice-message.ts";

/** An answer from Discord's CDN, or a fetch that refuses. */
const cdn = (content = Buffer.from("OpusHead")) => {
  const fetchAudio = vi.fn<typeof fetch>(async () => new Response(content));
  return fetchAudio;
};

const voice = { name: "voice-message.ogg", url: "https://cdn.example/audio", contentType: "audio/ogg" };

it("detects audio by content type, also with its codec parameters", () => {
  expect(audioFormat({ name: "x", contentType: "audio/ogg; codecs=opus" })).toBe("ogg");
  expect(audioFormat({ name: "x", contentType: "audio/opus" })).toBe("ogg");
  expect(audioFormat({ name: "x", contentType: "audio/webm;codecs=opus" })).toBe("webm");
  expect(audioFormat({ name: "x", contentType: "audio/mpeg" })).toBe("mp3");
  expect(audioFormat({ name: "x", contentType: "audio/x-wav" })).toBe("wav");
  expect(audioFormat({ name: "x", contentType: "audio/mp4" })).toBe("m4a");
});

it("detects audio by extension when the content type does not say", () => {
  expect(audioFormat({ name: "voice-message.ogg" })).toBe("ogg");
  expect(audioFormat({ name: "note.OPUS" })).toBe("ogg");
  expect(audioFormat({ name: "note.m4a", contentType: "application/octet-stream" })).toBe("m4a");
  expect(audioFormat({ name: "note.mp3", contentType: "audio/x-unknown" })).toBe("mp3");
});

it("leaves anything that is not audio alone", () => {
  expect(audioFormat({ name: "photo.jpg", contentType: "image/jpeg" })).toBeUndefined();
  expect(audioFormat({ name: "notes.txt" })).toBeUndefined();
  expect(audioFormat({ name: "video.mp4", contentType: "video/mp4" })).toBeUndefined();
});

it("puts what a voice message says in its place", async () => {
  const fetchAudio = cdn();
  const transcribe = vi.fn(async () => "  Remember the milk. ");
  expect(await withVoiceMessage({ content: "", attachments: [voice] }, { transcribe }, fetchAudio)).toEqual({
    content: "[transcribed from voice: Remember the milk.]",
    attachments: [],
  });
  expect(transcribe).toHaveBeenCalledWith(Buffer.from("OpusHead"), "ogg");
  expect(fetchAudio).toHaveBeenCalledWith(voice.url, expect.anything());
});

it("keeps what was written and the other attachments", async () => {
  const photo = { name: "photo.jpg", url: "https://cdn.example/photo", contentType: "image/jpeg", size: 1234 };
  const spoken = await withVoiceMessage(
    { content: "look", attachments: [{ ...voice, size: 4321 }, photo] },
    { transcribe: async () => "at this" },
    cdn(),
  );
  expect(spoken).toEqual({
    content: "look\n\n[transcribed from voice: at this]",
    attachments: [{ name: "photo.jpg", url: "https://cdn.example/photo", contentType: "image/jpeg", size: 1234 }],
  });
});

it("says a voice message could not be transcribed rather than dropping it", async () => {
  for (const speech of [
    { transcribe: async () => "" },
    { transcribe: async () => Promise.reject(new Error("402: Insufficient credits")) },
  ]) {
    const { content } = await withVoiceMessage({ content: "", attachments: [voice] }, speech, cdn());
    expect(content).toMatch(/^\[Voice message/);
  }
  const unreachable = vi.fn<typeof fetch>(async () => new Response("gone", { status: 404 }));
  expect(
    (await withVoiceMessage({ content: "hi", attachments: [voice] }, { transcribe: vi.fn() }, unreachable)).content,
  ).toBe("hi\n\n[Voice message: could not be transcribed]");
});

it("does not read audio that is too big or too long", async () => {
  const fetchAudio = cdn();
  const speech = { transcribe: vi.fn() };
  const big = await withVoiceMessage(
    { content: "", attachments: [{ ...voice, size: 50 * 1024 * 1024 }] },
    speech,
    fetchAudio,
  );
  const long = await withVoiceMessage(
    { content: "", attachments: [{ ...voice, durationSecs: 3600 }] },
    speech,
    fetchAudio,
  );
  expect(big.content).toContain("20 MB limit");
  expect(long.content).toContain("10 minute limit");
  expect(fetchAudio).not.toHaveBeenCalled();
  expect(speech.transcribe).not.toHaveBeenCalled();
});
