import { z } from "zod";

const bool = z
  .enum(["0", "1", "false", "true", "no", "yes", "off", "on"])
  .optional()
  .transform((value) => value !== undefined && ["1", "true", "yes", "on"].includes(value));

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  REST_API_TOKEN: z.string().min(1),
  TELEGRAM_REST_API_TOKEN: z.string().min(1).optional(),
  ADMIN_REST_API_TOKEN: z.string().min(1).optional(),
  WORKER_REST_API_TOKEN: z.string().min(1).optional(),
  JWT_SECRET: z.string().min(16),
  ALLOWED_ORIGINS: z.string().default("http://localhost:3000"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  DATABASE_POOL_MIN_SIZE: z.coerce.number().int().min(0).default(1),
  DATABASE_POOL_MAX_SIZE: z.coerce.number().int().min(1).default(10),
  REDIS_URL: z.string().default(""),
  OPENROUTER_BASE_URL: z.string().url().default("https://openrouter.ai/api/v1"),
  OPENROUTER_API_KEY: z.string().min(1),
  OPENROUTER_MODEL: z.string().min(1).default("google/gemini-3-flash-preview"),
  OPENROUTER_CONVERSATION_MODEL: z.string().min(1).default("google/gemini-3-flash-preview"),
  OPENROUTER_CORRECTION_MODEL: z.string().min(1).default("google/gemini-3.1-pro-preview"),
  OPENROUTER_PHRASE_MODEL: z.string().min(1).default("google/gemini-3-flash-preview"),
  OPENROUTER_EVALUATION_MODEL: z.string().min(1).default("google/gemini-3.1-pro-preview"),
  OPENROUTER_ALLOWED_PROVIDERS: z.string().default(""),
  OPENROUTER_ALLOW_FALLBACKS: bool,
  OPENROUTER_REQUIRE_ZDR: bool,
  OPENROUTER_LOG_CONTENT: bool,
  OPENROUTER_MAX_RETRIES: z.coerce.number().int().min(0).max(3).default(1),
  OPENROUTER_MAX_TOKENS: z.coerce.number().int().min(1).max(4096).default(2048),
  LLM_TIMEOUT_SECONDS: z.coerce.number().positive().default(45),
  STT_PROVIDER: z.enum(["chain", "openai", "deepgram", "elevenlabs", "gemini"]).default("chain"),
  STT_FALLBACK_PROVIDER: z.enum(["", "openai", "deepgram", "elevenlabs"]).default(""),
  STT_MODEL: z.string().default("scribe_v2->fallback->gemini-3.1-pro-preview@high"),
  STT_TIMEOUT_SECONDS: z.coerce.number().positive().default(45),
  OPENAI_API_KEY: z.string().default(""),
  DEEPGRAM_API_KEY: z.string().default(""),
  ELEVEN_API_KEY: z.string().default(""),
  ELEVENLABS_API_KEY: z.string().default(""),
  GEMINI_API_KEY: z.string().default(""),
  TTS_MODEL: z.string().default("gpt-4o-mini-tts"),
  TTS_VOICE: z.string().default("onyx"),
  TTS_TIMEOUT_SECONDS: z.coerce.number().positive().default(30),
  TELEGRAM_BOT_TOKEN: z.string().default(""),
  GOOGLE_CLIENT_ID: z.string().default(""),
  BOT_PRIVATE: z.string().default("false"),
  MAINTENANCE_MESSAGE: z.string().default(""),
  ADMIN_TELEGRAM_IDS: z.string().default(""),
  RATE_LIMIT_SHORT_COUNT: z.string().default("20"),
  RATE_LIMIT_SHORT_HOURS: z.string().default("1"),
  RATE_LIMIT_LONG_COUNT: z.string().default("100"),
  RATE_LIMIT_LONG_DAYS: z.string().default("1"),
  STRIPE_SECRET_KEY: z.string().default(""),
  STRIPE_WEBHOOK_SECRET: z.string().default(""),
  STRIPE_PRICE_ID: z.string().default(""),
  STRIPE_YEARLY_PRICE_ID: z.string().default(""),
  STRIPE_RETENTION_COUPON_ID: z.string().default(""),
  SUBSCRIPTION_MONTHLY_RENEWAL_PRICE_LABEL: z.string().default("€9.99/month"),
  SUBSCRIPTION_YEARLY_RENEWAL_PRICE_LABEL: z.string().default("€79/year"),
  SUBSCRIPTION_SUCCESS_URL: z.string().default("http://localhost:3000/account?subscribed=1"),
  SUBSCRIPTION_CANCEL_URL: z.string().default("http://localhost:3000/account"),
  SUBSCRIPTION_CHECKOUT_FALLBACK_URL: z.string().default(""),
  CORRECTION_TEMPERATURE: z.string().default("0.2"),
  CONVERSATION_TEMPERATURE: z.string().default("0.5"),
  HISTORY_LIMIT: z.string().default("20"),
  STT_PROMPT: z
    .string()
    .default("Slovenian language learner practice. Transcribe spoken Slovenian accurately."),
  TTS_PROVIDER: z.string().default("openai"),
});

export type RestConfig = ReturnType<typeof loadConfig>;

export function loadConfig(environment: NodeJS.ProcessEnv = process.env) {
  const value = schema.parse(environment);
  if (value.DATABASE_POOL_MIN_SIZE > value.DATABASE_POOL_MAX_SIZE) {
    throw new Error("DATABASE_POOL_MIN_SIZE cannot exceed DATABASE_POOL_MAX_SIZE");
  }
  const serviceTokens = new Map<string, string>([[value.REST_API_TOKEN, "internal"]]);
  if (value.TELEGRAM_REST_API_TOKEN) serviceTokens.set(value.TELEGRAM_REST_API_TOKEN, "telegram");
  if (value.ADMIN_REST_API_TOKEN) serviceTokens.set(value.ADMIN_REST_API_TOKEN, "admin");
  if (value.WORKER_REST_API_TOKEN) serviceTokens.set(value.WORKER_REST_API_TOKEN, "worker");
  return {
    databaseUrl: value.DATABASE_URL,
    poolMin: value.DATABASE_POOL_MIN_SIZE,
    poolMax: value.DATABASE_POOL_MAX_SIZE,
    serviceTokens,
    jwtSecret: value.JWT_SECRET,
    allowedOrigins: value.ALLOWED_ORIGINS.split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    port: value.PORT,
    redisUrl: value.REDIS_URL,
    openrouter: {
      baseUrl: value.OPENROUTER_BASE_URL.replace(/\/$/, ""),
      apiKey: value.OPENROUTER_API_KEY,
      defaultModel: value.OPENROUTER_MODEL,
      models: {
        conversation: value.OPENROUTER_CONVERSATION_MODEL,
        correction: value.OPENROUTER_CORRECTION_MODEL,
        phrase: value.OPENROUTER_PHRASE_MODEL,
        evaluation: value.OPENROUTER_EVALUATION_MODEL,
      },
      allowedProviders: value.OPENROUTER_ALLOWED_PROVIDERS.split(",")
        .map((item) => item.trim())
        .filter(Boolean),
      allowFallbacks: value.OPENROUTER_ALLOW_FALLBACKS,
      requireZdr: value.OPENROUTER_REQUIRE_ZDR,
      logContent: value.OPENROUTER_LOG_CONTENT,
      maxRetries: value.OPENROUTER_MAX_RETRIES,
      maxTokens: value.OPENROUTER_MAX_TOKENS,
      timeoutMs: value.LLM_TIMEOUT_SECONDS * 1000,
    },
    speech: {
      sttProvider: value.STT_PROVIDER,
      sttFallbackProvider: value.STT_FALLBACK_PROVIDER || undefined,
      sttModel: value.STT_MODEL,
      sttTimeoutMs: value.STT_TIMEOUT_SECONDS * 1000,
      openaiApiKey: value.OPENAI_API_KEY,
      deepgramApiKey: value.DEEPGRAM_API_KEY,
      elevenlabsApiKey: value.ELEVENLABS_API_KEY || value.ELEVEN_API_KEY,
      geminiApiKey: value.GEMINI_API_KEY,
      sttPrompt: value.STT_PROMPT,
      ttsModel: value.TTS_MODEL,
      ttsVoice: value.TTS_VOICE,
      ttsTimeoutMs: value.TTS_TIMEOUT_SECONDS * 1000,
    },
    telegramBotToken: value.TELEGRAM_BOT_TOKEN,
    googleClientId: value.GOOGLE_CLIENT_ID,
    runtimeDefaults: {
      bot_private: value.BOT_PRIVATE,
      maintenance_message: value.MAINTENANCE_MESSAGE,
      admin_telegram_ids: value.ADMIN_TELEGRAM_IDS,
      rate_limit_short_count: value.RATE_LIMIT_SHORT_COUNT,
      rate_limit_short_hours: value.RATE_LIMIT_SHORT_HOURS,
      rate_limit_long_count: value.RATE_LIMIT_LONG_COUNT,
      rate_limit_long_days: value.RATE_LIMIT_LONG_DAYS,
      correction_temperature: value.CORRECTION_TEMPERATURE,
      conversation_temperature: value.CONVERSATION_TEMPERATURE,
      history_limit: value.HISTORY_LIMIT,
      stt_provider: value.STT_PROVIDER,
      stt_model: value.STT_MODEL,
      stt_prompt: value.STT_PROMPT,
      tts_provider: value.TTS_PROVIDER,
      tts_model: value.TTS_MODEL,
      tts_voice: value.TTS_VOICE,
    },
    stripe: {
      secretKey: value.STRIPE_SECRET_KEY,
      webhookSecret: value.STRIPE_WEBHOOK_SECRET,
      priceId: value.STRIPE_PRICE_ID,
      yearlyPriceId: value.STRIPE_YEARLY_PRICE_ID || undefined,
      retentionCouponId: value.STRIPE_RETENTION_COUPON_ID || undefined,
      monthlyRenewalPriceLabel: value.SUBSCRIPTION_MONTHLY_RENEWAL_PRICE_LABEL,
      yearlyRenewalPriceLabel: value.SUBSCRIPTION_YEARLY_RENEWAL_PRICE_LABEL,
      successUrl: value.SUBSCRIPTION_SUCCESS_URL,
      cancelUrl: value.SUBSCRIPTION_CANCEL_URL,
      checkoutFallbackUrl: value.SUBSCRIPTION_CHECKOUT_FALLBACK_URL || undefined,
    },
  };
}
