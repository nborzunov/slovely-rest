export class SpeechProviderError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly retryable = true,
    readonly rawResponse?: unknown,
  ) {
    super(message);
    this.name = "SpeechProviderError";
  }
}

export function audioFilename(contentType: string): string {
  if (contentType.includes("wav")) return "voice.wav";
  if (contentType.includes("mpeg") || contentType.includes("mp3")) return "voice.mp3";
  if (contentType.includes("mp4") || contentType.includes("m4a")) return "voice.m4a";
  if (contentType.includes("webm")) return "voice.webm";
  return "voice.ogg";
}

export function audioFormat(contentType: string): string {
  if (contentType.includes("wav")) return "wav";
  if (contentType.includes("mpeg") || contentType.includes("mp3")) return "mp3";
  if (contentType.includes("mp4") || contentType.includes("m4a")) return "m4a";
  if (contentType.includes("webm")) return "webm";
  if (contentType.includes("flac")) return "flac";
  return "ogg";
}

export function withProviderPrefix(model: string, provider: string): string {
  return model.includes("/") ? model : `${provider}/${model}`;
}

/** OpenAI audio APIs want bare ids (`gpt-4o-mini-tts`), not OpenRouter slugs. */
export function openaiAudioModel(model: string): string {
  return model.includes("/") ? (model.split("/").pop() ?? model) : model;
}

export function normalizedText(value: unknown): string {
  return typeof value === "string" ? value.trim().replaceAll(/\s+/g, " ") : "";
}

export function containsCyrillic(text: string): boolean {
  return /\p{Script=Cyrillic}/u.test(text);
}
