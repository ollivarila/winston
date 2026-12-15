import type { AudioFormat, Speech } from "./speech.ts";

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_SECONDS = 600;
const FETCH_TIMEOUT_MS = 30_000;

/** What the service takes. Ogg is Discord's own voice message format (Opus in an Ogg container), so it goes as it is. */
const FORMATS = new Map<string, AudioFormat>([
  ["ogg", "ogg"],
  ["oga", "ogg"],
  ["opus", "ogg"],
  ["mp3", "mp3"],
  ["mpeg", "mp3"],
  ["m4a", "m4a"],
  ["wav", "wav"],
  ["webm", "webm"],
  ["flac", "flac"],
  ["aac", "aac"],
]);

/** An audio file in a message, as the receiver sees it. */
export type AudioAttachment = {
  readonly name: string;
  readonly url: string;
  readonly contentType?: string;
  readonly size?: number;
  readonly durationSecs?: number;
};

/** A message as the agent gets it, with a voice message already turned into words. */
export type Spoken = {
  readonly content: string;
  /** Named only: a URL left out is one that carries a signature, for audio that was read instead. */
  readonly attachments: readonly { readonly name: string; readonly url?: string }[];
};

/**
 * Producer: replaces a voice message with what it says, marked as spoken, so it reaches the agent like a typed message
 * and is answered the same way. Only the first audio attachment is transcribed; others are listed by name as before.
 * Nothing fails the message: what cannot be transcribed is said instead, so the agent can ask for text. The URL carries
 * a signature, so it goes into the request and never into a log.
 */
export const withVoiceMessage = async (
  message: { readonly content: string; readonly attachments: readonly AudioAttachment[] },
  speech: Pick<Speech, "transcribe">,
  fetchAudio: typeof fetch = fetch,
): Promise<Spoken> => {
  const [voice] = message.attachments.flatMap((attachment) => {
    const format = audioFormat(attachment);
    return format === undefined ? [] : [{ attachment, format }];
  });
  // Everything else as it was, under its own URL. The audio is left out: read or not, its URL is not passed on.
  const attachments = message.attachments.flatMap(({ name, url, contentType, size }) =>
    name === voice?.attachment.name && url === voice.attachment.url
      ? []
      : [{ name, url, ...(contentType === undefined ? {} : { contentType }), ...(size === undefined ? {} : { size }) }],
  );
  if (voice === undefined) return { content: message.content, attachments };
  const { attachment, format } = voice;

  const said = (text: string): string => (message.content === "" ? text : `${message.content}\n\n${text}`);
  if (attachment.size !== undefined && attachment.size > MAX_BYTES) {
    return { content: said(tooBig(attachment.size)), attachments };
  }
  if (attachment.durationSecs !== undefined && attachment.durationSecs > MAX_SECONDS) {
    return { content: said(tooLong(attachment.durationSecs)), attachments };
  }
  try {
    const text = (await speech.transcribe(await download(attachment.url, fetchAudio), format)).trim();
    const spoken =
      text === "" ? "[Voice message, transcribed from voice: no words in it]" : `[transcribed from voice: ${text}]`;
    return { content: said(spoken), attachments };
  } catch {
    return { content: said("[Voice message: could not be transcribed]"), attachments };
  }
};

/** The container of an audio attachment, from its content type or else its name; undefined for anything else. */
export const audioFormat = ({
  name,
  contentType,
}: Pick<AudioAttachment, "name" | "contentType">): AudioFormat | undefined => {
  const type = contentType?.split(";")[0]?.trim().toLowerCase();
  if (type === "audio/opus" || type === "audio/ogg") return "ogg";
  if (type?.startsWith("audio/")) {
    const subtype = type.slice("audio/".length).replace(/^x-/, "");
    // `audio/mp4` is what an MP4 container is called, and `m4a` is what the service calls it.
    const format = subtype === "mp4" ? "m4a" : FORMATS.get(subtype);
    // An unknown subtype, e.g. `audio/x-m4r`, leaves it to the name.
    if (format !== undefined) return format;
  }
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  return extension === undefined ? undefined : FORMATS.get(extension);
};

const download = async (url: string, fetchAudio: typeof fetch): Promise<Buffer> => {
  const response = await fetchAudio(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`attachment answered ${response.status}`);
  // Measured again here: what the message declares is not to be trusted with memory.
  const audio = Buffer.from(await response.arrayBuffer());
  if (audio.length > MAX_BYTES) throw new Error(`attachment is ${audio.length} bytes`);
  return audio;
};

const tooLong = (durationSecs: number): string =>
  `[Voice message: ${Math.round(durationSecs)} s, over the 10 minute limit, so not transcribed]`;

const tooBig = (bytes: number): string =>
  `[Voice message: ${Math.round(bytes / 1024 / 1024)} MB, over the 20 MB limit, so not transcribed]`;
