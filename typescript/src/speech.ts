import { z } from "zod";

import type { RestConfig } from "./config.js";

export type Transcription = {
  text: string;
  provider: string;
  model: string;
  latencyMs: number;
  rawResponse?: unknown;
};
export type SttContext = { previousAssistantMessage?: string };
export interface SttProvider {
  transcribe(
    audio: Uint8Array,
    contentType: string,
    signal?: AbortSignal,
    context?: SttContext,
  ): Promise<Transcription>;
}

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

function audioFilename(contentType: string): string {
  if (contentType.includes("wav")) return "voice.wav";
  if (contentType.includes("mpeg") || contentType.includes("mp3")) return "voice.mp3";
  if (contentType.includes("mp4") || contentType.includes("m4a")) return "voice.m4a";
  if (contentType.includes("webm")) return "voice.webm";
  return "voice.ogg";
}

function normalizedText(value: unknown): string {
  return typeof value === "string" ? value.trim().replaceAll(/\s+/g, " ") : "";
}

function containsCyrillic(text: string): boolean {
  return /\p{Script=Cyrillic}/u.test(text);
}

function contextualPrompt(config: RestConfig["speech"], context?: SttContext): string {
  return [
    config.sttPrompt,
    context?.previousAssistantMessage
      ? `Previous assistant message for conversational context: ${context.previousAssistantMessage}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export class OpenAiStt implements SttProvider {
  constructor(
    private readonly config: RestConfig["speech"],
    private readonly fetchImpl: typeof fetch,
    private readonly model = config.sttModel,
  ) {}
  async transcribe(
    audio: Uint8Array,
    contentType: string,
    signal?: AbortSignal,
    context?: SttContext,
  ): Promise<Transcription> {
    if (!this.config.openaiApiKey)
      throw new SpeechProviderError("OPENAI_API_KEY is missing", "openai", false);
    const started = performance.now();
    const form = new FormData();
    form.set("model", this.model);
    form.set("language", "sl");
    const prompt = contextualPrompt(this.config, context);
    if (prompt) form.set("prompt", prompt);
    form.set("file", new Blob([audio], { type: contentType }), audioFilename(contentType));
    const response = await this.fetchImpl("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${this.config.openaiApiKey}` },
      body: form,
      ...(signal ? { signal } : {}),
    });
    if (!response.ok)
      throw new SpeechProviderError(
        `OpenAI STT returned ${response.status}`,
        "openai",
        response.status === 408 || response.status === 429 || response.status >= 500,
        await response.text(),
      );
    const value = z.object({ text: z.string() }).parse(await response.json());
    const text = normalizedText(value.text);
    if (!text)
      throw new SpeechProviderError("OpenAI STT returned empty text", "openai", true, value);
    return {
      text,
      provider: "openai",
      model: this.model,
      latencyMs: Math.round(performance.now() - started),
      rawResponse: value,
    };
  }
}

export class DeepgramStt implements SttProvider {
  constructor(
    private readonly config: RestConfig["speech"],
    private readonly fetchImpl: typeof fetch,
    private readonly model = "nova-3",
  ) {}
  async transcribe(
    audio: Uint8Array,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<Transcription> {
    if (!this.config.deepgramApiKey)
      throw new SpeechProviderError("DEEPGRAM_API_KEY is missing", "deepgram", false);
    const started = performance.now();
    const query = new URLSearchParams({ language: "sl", model: this.model });
    const response = await this.fetchImpl(
      `https://api.deepgram.com/v1/listen?${query.toString()}`,
      {
        method: "POST",
        headers: {
          Authorization: `Token ${this.config.deepgramApiKey}`,
          "Content-Type": contentType,
        },
        body: audio,
        ...(signal ? { signal } : {}),
      },
    );
    if (!response.ok)
      throw new SpeechProviderError(
        `Deepgram returned ${response.status}`,
        "deepgram",
        response.status === 408 || response.status === 429 || response.status >= 500,
        await response.text(),
      );
    const value = (await response.json()) as {
      results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> };
    };
    const text = normalizedText(value.results?.channels?.[0]?.alternatives?.[0]?.transcript);
    if (!text)
      throw new SpeechProviderError("Deepgram returned empty text", "deepgram", true, value);
    return {
      text,
      provider: "deepgram",
      model: this.model,
      latencyMs: Math.round(performance.now() - started),
      rawResponse: value,
    };
  }
}

const elevenLabsResponse = z
  .object({
    text: z.string(),
    words: z
      .array(
        z.object({ type: z.string().optional(), logprob: z.number().optional() }).passthrough(),
      )
      .optional(),
  })
  .passthrough();

export class ElevenLabsStt implements SttProvider {
  constructor(
    private readonly config: RestConfig["speech"],
    private readonly fetchImpl: typeof fetch,
    private readonly model = "scribe_v2",
  ) {}
  async transcribe(
    audio: Uint8Array,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<Transcription> {
    if (!this.config.elevenlabsApiKey)
      throw new SpeechProviderError("ELEVENLABS_API_KEY is missing", "elevenlabs", false);
    const started = performance.now();
    const form = new FormData();
    form.set("model_id", this.model);
    form.set("language_code", "sl");
    form.set("tag_audio_events", "false");
    form.set("temperature", "0");
    form.set("timestamps_granularity", "none");
    form.set("file", new Blob([audio], { type: contentType }), audioFilename(contentType));
    const response = await this.fetchImpl("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": this.config.elevenlabsApiKey },
      body: form,
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      const raw = await response.text();
      throw new SpeechProviderError(
        `ElevenLabs STT returned ${response.status}`,
        "elevenlabs",
        response.status === 408 || response.status === 429 || response.status >= 500,
        raw,
      );
    }
    const value = elevenLabsResponse.parse(await response.json());
    const text = normalizedText(value.text);
    if (!text)
      throw new SpeechProviderError(
        "ElevenLabs STT returned empty text",
        "elevenlabs",
        true,
        value,
      );
    if (containsCyrillic(text))
      throw new SpeechProviderError(
        "ElevenLabs returned Cyrillic for Slovenian audio",
        "elevenlabs",
        false,
        value,
      );
    return {
      text,
      provider: "elevenlabs",
      model: this.model,
      latencyMs: Math.round(performance.now() - started),
      rawResponse: value,
    };
  }
}

const geminiResponse = z.object({
  candidates: z.array(
    z.object({ content: z.object({ parts: z.array(z.object({ text: z.string().optional() })) }) }),
  ),
});

export class GeminiStt implements SttProvider {
  constructor(
    private readonly config: RestConfig["speech"],
    private readonly fetchImpl: typeof fetch,
    private readonly requestedModel = "gemini-3.1-pro-preview@high",
  ) {}
  async transcribe(
    audio: Uint8Array,
    contentType: string,
    signal?: AbortSignal,
    context?: SttContext,
  ): Promise<Transcription> {
    if (!this.config.geminiApiKey)
      throw new SpeechProviderError("GEMINI_API_KEY is missing", "gemini", false);
    const started = performance.now();
    const [apiModel, thinkingLevel] = this.requestedModel.split("@");
    const prompt = `${contextualPrompt(this.config, context)}\n\nReturn strict JSON only as {"transcript":"..."}. Do not explain, translate, or add markdown.`;
    const response = await this.fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(apiModel ?? this.requestedModel)}:generateContent?key=${encodeURIComponent(this.config.geminiApiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  inlineData: {
                    mimeType: contentType,
                    data: Buffer.from(audio).toString("base64"),
                  },
                },
                { text: prompt },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: { transcript: { type: "STRING" } },
              required: ["transcript"],
            },
            ...(thinkingLevel
              ? { thinkingConfig: { thinkingLevel: thinkingLevel.toUpperCase() } }
              : {}),
          },
        }),
        ...(signal ? { signal } : {}),
      },
    );
    if (!response.ok) {
      const raw = await response.text();
      throw new SpeechProviderError(
        `Gemini STT returned ${response.status}`,
        "gemini",
        response.status === 408 || response.status === 429 || response.status >= 500,
        raw,
      );
    }
    const value = geminiResponse.parse(await response.json());
    const rawText =
      value.candidates[0]?.content.parts.map((part) => part.text ?? "").join("") ?? "";
    let transcript = "";
    try {
      transcript = normalizedText(
        z.object({ transcript: z.string() }).parse(JSON.parse(rawText)).transcript,
      );
    } catch (error) {
      throw new SpeechProviderError(
        `Gemini returned invalid transcript JSON: ${String(error)}`,
        "gemini",
        true,
        value,
      );
    }
    if (!transcript)
      throw new SpeechProviderError("Gemini returned empty text", "gemini", true, value);
    return {
      text: transcript,
      provider: "gemini",
      model: this.requestedModel,
      latencyMs: Math.round(performance.now() - started),
      rawResponse: value,
    };
  }
}

export type ConfidenceAnalysis = {
  suspicious: boolean;
  reasons: string[];
  avgLogprob?: number;
  medianLogprob?: number;
  worstLogprob?: number;
  worstQuartileAvgLogprob?: number;
  lowConfidenceRatio?: number;
  wordCount: number;
};

export function analyzeElevenLabs(result: Transcription): ConfidenceAnalysis {
  const raw = elevenLabsResponse.safeParse(result.rawResponse);
  if (!raw.success) return { suspicious: true, reasons: ["missing_raw_payload"], wordCount: 0 };
  if (containsCyrillic(result.text))
    return { suspicious: true, reasons: ["cyrillic_output"], wordCount: 0 };
  const logprobs = (raw.data.words ?? [])
    .filter((word) => word.type === "word" && typeof word.logprob === "number")
    .map((word) => word.logprob as number);
  if (!logprobs.length)
    return { suspicious: true, reasons: ["missing_word_logprobs"], wordCount: 0 };
  const sorted = [...logprobs].sort((a, b) => a - b);
  const avg = logprobs.reduce((sum, value) => sum + value, 0) / logprobs.length;
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2
      ? (sorted[middle] ?? 0)
      : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  const worst = sorted[0] ?? 0;
  const lowTail = sorted.slice(0, Math.max(1, Math.floor(sorted.length / 4)));
  const worstQuartile = lowTail.reduce((sum, value) => sum + value, 0) / lowTail.length;
  const lowRatio = logprobs.filter((value) => value <= -0.12).length / logprobs.length;
  const reasons: string[] = [];
  if (avg <= -0.15) reasons.push("low_avg_logprob");
  if (median <= -0.1) reasons.push("low_median_logprob");
  if (worstQuartile <= -0.2) reasons.push("weak_low_tail_logprob");
  if (worst <= -0.65) reasons.push("very_low_single_word_logprob");
  if (worst <= -0.4 && avg <= -0.1) reasons.push("single_word_instability");
  if (lowRatio >= 0.34) reasons.push("high_low_confidence_word_ratio");
  const strong = new Set([
    "cyrillic_output",
    "missing_raw_payload",
    "missing_word_logprobs",
    "low_avg_logprob",
    "low_median_logprob",
    "high_low_confidence_word_ratio",
    "single_word_instability",
  ]);
  return {
    suspicious: reasons.some((reason) => strong.has(reason)) || reasons.length >= 2,
    reasons,
    avgLogprob: avg,
    medianLogprob: median,
    worstLogprob: worst,
    worstQuartileAvgLogprob: worstQuartile,
    lowConfidenceRatio: lowRatio,
    wordCount: logprobs.length,
  };
}

export class QualityChainedStt implements SttProvider {
  constructor(
    private readonly primary: SttProvider,
    private readonly fallback: SttProvider,
    private readonly model: string,
  ) {}
  async transcribe(
    audio: Uint8Array,
    contentType: string,
    signal?: AbortSignal,
    context?: SttContext,
  ): Promise<Transcription> {
    const stages: unknown[] = [];
    let decision: unknown;
    try {
      const first = await this.primary.transcribe(audio, contentType, signal, context);
      const analysis = analyzeElevenLabs(first);
      stages.push({
        provider: first.provider,
        model: first.model,
        status: "success",
        selected: !analysis.suspicious,
        text: first.text,
        latency_ms: first.latencyMs,
        analysis,
        raw_response: first.rawResponse,
      });
      if (!analysis.suspicious)
        return {
          ...first,
          model: this.model,
          rawResponse: {
            provider_type: "chain",
            selected_stage: "elevenlabs",
            fallback_triggered: false,
            decision: { reason: "elevenlabs_accepted", analysis },
            stages,
          },
        };
      decision = { reason: "elevenlabs_suspicious", analysis };
    } catch (error) {
      stages.push({
        provider: "elevenlabs",
        status: "failure",
        error_message: String(error),
        raw_response: error instanceof SpeechProviderError ? error.rawResponse : undefined,
      });
      decision = { reason: "elevenlabs_failed", error: String(error) };
    }
    try {
      const second = await this.fallback.transcribe(audio, contentType, signal, context);
      stages.push({
        provider: second.provider,
        model: second.model,
        status: "success",
        selected: true,
        text: second.text,
        latency_ms: second.latencyMs,
        raw_response: second.rawResponse,
      });
      return {
        ...second,
        model: this.model,
        rawResponse: {
          provider_type: "chain",
          selected_stage: `${second.provider}_fallback`,
          fallback_triggered: true,
          decision,
          stages,
        },
      };
    } catch (error) {
      stages.push({
        provider: "fallback",
        status: "failure",
        error_message: String(error),
        raw_response: error instanceof SpeechProviderError ? error.rawResponse : undefined,
      });
      throw new SpeechProviderError(
        "Chained STT failed after ElevenLabs fallback",
        "chain",
        error instanceof SpeechProviderError ? error.retryable : true,
        {
          provider_type: "chain",
          selected_stage: null,
          fallback_triggered: true,
          decision,
          stages,
        },
      );
    }
  }
}

export class ChainedStt implements SttProvider {
  constructor(private readonly providers: SttProvider[]) {}
  async transcribe(
    audio: Uint8Array,
    contentType: string,
    signal?: AbortSignal,
    context?: SttContext,
  ): Promise<Transcription> {
    let last: unknown;
    for (const provider of this.providers) {
      try {
        return await provider.transcribe(audio, contentType, signal, context);
      } catch (error) {
        last = error;
      }
    }
    throw last instanceof Error
      ? last
      : new SpeechProviderError("No STT provider configured", "none");
  }
}

function chainModels(model: string): { primary: string; fallback: string } {
  const [primary = "scribe_v2", fallback = "gemini-3.1-pro-preview@high"] =
    model.split("->fallback->");
  return { primary, fallback };
}

export function createSttForModel(
  config: RestConfig,
  providerName: string,
  model: string,
  fetchImpl: typeof fetch = fetch,
): SttProvider {
  if (providerName === "chain") {
    const models = chainModels(model);
    const fallback = models.fallback.startsWith("gemini-")
      ? new GeminiStt(config.speech, fetchImpl, models.fallback)
      : new OpenAiStt(config.speech, fetchImpl, models.fallback);
    return new QualityChainedStt(
      new ElevenLabsStt(config.speech, fetchImpl, models.primary),
      fallback,
      `${models.primary}->fallback->${models.fallback}`,
    );
  }
  if (providerName === "gemini") return new GeminiStt(config.speech, fetchImpl, model);
  if (providerName === "deepgram") return new DeepgramStt(config.speech, fetchImpl, model);
  if (providerName === "elevenlabs") return new ElevenLabsStt(config.speech, fetchImpl, model);
  return new OpenAiStt(config.speech, fetchImpl, model);
}

export function createStt(config: RestConfig, fetchImpl: typeof fetch = fetch): SttProvider {
  if (config.speech.sttProvider === "chain")
    return createSttForModel(config, "chain", config.speech.sttModel, fetchImpl);
  const primary = createSttForModel(
    config,
    config.speech.sttProvider,
    config.speech.sttModel,
    fetchImpl,
  );
  if (!config.speech.sttFallbackProvider) return primary;
  return new ChainedStt([
    primary,
    createSttForModel(config, config.speech.sttFallbackProvider, config.speech.sttModel, fetchImpl),
  ]);
}

export function createRuntimeStt(
  config: RestConfig,
  readSetting: (key: string, fallback: string) => Promise<string>,
  fetchImpl: typeof fetch = fetch,
): SttProvider {
  let cachedKey = "";
  let cached: SttProvider | undefined;
  return {
    async transcribe(audio, contentType, signal, context) {
      const [providerName, model, prompt, fallbackName] = await Promise.all([
        readSetting("stt_provider", config.runtimeDefaults.stt_provider),
        readSetting("stt_model", config.runtimeDefaults.stt_model),
        readSetting("stt_prompt", config.runtimeDefaults.stt_prompt),
        readSetting("stt_fallback_provider", config.speech.sttFallbackProvider ?? ""),
      ]);
      const key = `${providerName}\0${model}\0${prompt}\0${fallbackName}`;
      if (!cached || cachedKey !== key) {
        const runtimeConfig: RestConfig = {
          ...config,
          speech: { ...config.speech, sttPrompt: prompt },
        };
        const supported = new Set(["chain", "openai", "gemini", "elevenlabs", "deepgram"]);
        if (!supported.has(providerName))
          throw new SpeechProviderError(
            `Unsupported runtime STT provider: ${providerName}`,
            "configuration",
            false,
          );
        const primary = createSttForModel(runtimeConfig, providerName, model, fetchImpl);
        cached =
          fallbackName && supported.has(fallbackName)
            ? new ChainedStt([
                primary,
                createSttForModel(runtimeConfig, fallbackName, model, fetchImpl),
              ])
            : primary;
        cachedKey = key;
      }
      return cached.transcribe(audio, contentType, signal, context);
    },
  };
}

export async function synthesizeSlovenian(
  config: RestConfig,
  text: string,
  speed: number,
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array> {
  if (!config.speech.openaiApiKey)
    throw new SpeechProviderError("OPENAI_API_KEY is missing", "openai");
  const response = await fetchImpl("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.speech.openaiApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.speech.ttsModel,
      voice: config.speech.ttsVoice,
      input: text,
      speed,
      response_format: "opus",
    }),
    signal: AbortSignal.timeout(config.speech.ttsTimeoutMs),
  });
  if (!response.ok)
    throw new SpeechProviderError(`OpenAI TTS returned ${response.status}`, "openai");
  return new Uint8Array(await response.arrayBuffer());
}
