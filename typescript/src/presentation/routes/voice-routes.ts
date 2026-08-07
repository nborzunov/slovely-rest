import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { serviceAuthenticator } from "../../auth.js";
import type { RestConfig } from "../../config.js";

export function registerVoiceRoutes(app: FastifyInstance, config: RestConfig): void {
  const serviceAuth = serviceAuthenticator(config);

  app.put(
    "/v1/voice-replies/:chat_id/:message_id/transcription",
    { preHandler: serviceAuth },
    async (request, reply) => {
      const params = z
        .object({ chat_id: z.coerce.number().int(), message_id: z.coerce.number().int() })
        .parse(request.params);
      const body = z
        .object({ text: z.string(), ttl_seconds: z.number().int().positive().max(604800) })
        .parse(request.body);
      await app.store.putVoiceTranscription(
        params.chat_id,
        params.message_id,
        body.text,
        body.ttl_seconds,
      );
      return reply.status(204).send();
    },
  );

  app.get(
    "/v1/voice-replies/:chat_id/:message_id/transcription",
    { preHandler: serviceAuth },
    async (request) => {
      const params = z
        .object({ chat_id: z.coerce.number().int(), message_id: z.coerce.number().int() })
        .parse(request.params);
      return { text: await app.store.getVoiceTranscription(params.chat_id, params.message_id) };
    },
  );

  app.post("/v1/stt-reports", { preHandler: serviceAuth }, async (request) => {
    const body = z
      .object({
        user_id: z.number().int().positive(),
        chat_id: z.number().int(),
        message_id: z.number().int(),
        transcript_text: z.string(),
        voice_file_id: z.string(),
      })
      .parse(request.body);
    const existing = await app.store.query(
      "SELECT * FROM stt_reports WHERE chat_id=$1 AND message_id=$2 LIMIT 1",
      [body.chat_id, body.message_id],
    );
    if (existing.rows[0]) return existing.rows[0];
    const created = await app.store.query(
      `INSERT INTO stt_reports
       (user_id,chat_id,message_id,transcript_text,voice_file_id,created_at)
       VALUES ($1,$2,$3,$4,$5,NOW()) RETURNING *`,
      [body.user_id, body.chat_id, body.message_id, body.transcript_text, body.voice_file_id],
    );
    return created.rows[0] ?? { status: "created" };
  });

  app.post("/v1/voice/transcribe", { preHandler: serviceAuth }, async (request) => {
    const { user_id, chat_id, message_id, voice_file_id } = z
      .object({
        user_id: z.coerce.number().int().positive(),
        chat_id: z.coerce.number().int().optional(),
        message_id: z.coerce.number().int().optional(),
        voice_file_id: z.string().optional(),
      })
      .parse(request.query);
    const file = await request.file();
    if (!file) throw Object.assign(new Error("Voice file is required"), { statusCode: 422 });
    const bytes = new Uint8Array(await file.toBuffer());
    if (bytes.byteLength > 20_000_000) {
      throw Object.assign(new Error("Voice file is too large"), { statusCode: 413 });
    }
    const history = await app.store.getHistory(user_id);
    const previousAssistantMessage = [...history]
      .reverse()
      .find((item) => item.role === "assistant")?.content;
    const result = await app.stt.transcribe(
      bytes,
      file.mimetype,
      AbortSignal.timeout(config.speech.sttTimeoutMs),
      previousAssistantMessage ? { previousAssistantMessage } : undefined,
    );
    await app.store.query(
      `INSERT INTO stt_logs (user_id, model, audio_size, latency_ms, request_id, created_at)
       VALUES ($1,$2,$3,$4,$5,NOW())`,
      [user_id, result.model, bytes.byteLength, result.latencyMs, request.id],
    );
    if (chat_id !== undefined && message_id !== undefined && voice_file_id) {
      await app.store.query(
        `INSERT INTO voice_transcript_meta
         (chat_id,message_id,user_id,transcript_text,voice_file_id,created_at)
         VALUES ($1,$2,$3,$4,$5,NOW())
         ON CONFLICT (chat_id,message_id) DO UPDATE SET transcript_text=EXCLUDED.transcript_text,
         voice_file_id=EXCLUDED.voice_file_id`,
        [chat_id, message_id, user_id, result.text, voice_file_id],
      );
    }
    const chain =
      result.rawResponse && typeof result.rawResponse === "object"
        ? (result.rawResponse as Record<string, unknown>)
        : undefined;
    const usableText = Boolean(result.text?.trim());
    await app.store.recordOperationAttempt({
      userId: user_id,
      operation: "stt",
      status: usableText ? "success" : "fail",
      ...(usableText ? {} : { errorMessage: "STT produced no usable text" }),
      details: {
        provider: result.provider,
        model: result.model,
        fallback_triggered: chain?.fallback_triggered === true,
      },
    });
    if (chain?.fallback_triggered === true) {
      await app.store.query(
        `INSERT INTO integration_errors
         (user_id,step,provider,error_type,error_message,details,created_at)
         VALUES ($1,'stt','chain','FallbackUsed','ElevenLabs result required STT fallback',$2,NOW())`,
        [user_id, JSON.stringify(chain)],
      );
    }
    return {
      text: result.text,
      latency_ms: result.latencyMs,
      provider: result.provider,
      model: result.model,
    };
  });
}
