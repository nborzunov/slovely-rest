import { spawn } from "node:child_process";

import type { RestConfig } from "../config.js";
import { SpeechProviderError, openaiAudioModel } from "./utils.js";

export type AudioTranscoder = (audio: Uint8Array) => Promise<Uint8Array>;

export async function transcodeMp3ToOggOpus(audio: Uint8Array): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "mp3",
      "-i",
      "pipe:0",
      "-c:a",
      "libopus",
      "-f",
      "ogg",
      "pipe:1",
    ]);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    ffmpeg.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    ffmpeg.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    ffmpeg.on("error", (error) => reject(error));
    ffmpeg.on("close", (code) => {
      if (code === 0) {
        resolve(new Uint8Array(Buffer.concat(stdout)));
        return;
      }
      reject(
        new SpeechProviderError(
          `ffmpeg TTS transcode failed${stderr.length ? `: ${Buffer.concat(stderr).toString("utf8").slice(0, 500)}` : ""}`,
          "ffmpeg",
          false,
        ),
      );
    });
    ffmpeg.stdin.end(audio);
  });
}

export async function synthesizeSlovenian(
  config: RestConfig,
  text: string,
  speed: number,
  fetchImpl: typeof fetch = fetch,
  transcode: AudioTranscoder = transcodeMp3ToOggOpus,
): Promise<Uint8Array> {
  const model = openaiAudioModel(config.speech.ttsModel);
  const response = await fetchImpl("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.speech.openaiApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      voice: config.speech.ttsVoice,
      input: text,
      speed,
      response_format: "mp3",
    }),
    signal: AbortSignal.timeout(config.speech.ttsTimeoutMs),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new SpeechProviderError(
      `OpenAI TTS returned ${response.status}${detail ? `: ${detail.slice(0, 500)}` : ""}`,
      "openai",
      response.status === 408 || response.status === 429 || response.status >= 500,
      detail,
    );
  }
  return transcode(new Uint8Array(await response.arrayBuffer()));
}
