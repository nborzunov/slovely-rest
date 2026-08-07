import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { serviceAuthenticator } from "../../auth.js";
import type { RestConfig } from "../../config.js";
import { SttEvaluationService } from "../../stt-eval.js";

const pageQuery = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export function registerAdminSttRoutes(app: FastifyInstance, config: RestConfig): void {
  const sttEvaluation = new SttEvaluationService(config, app.store);
  const service = serviceAuthenticator(config);
  const admin = async (request: FastifyRequest): Promise<void> => {
    await service(request);
    if (
      request.principal?.kind !== "service" ||
      !["admin", "internal"].includes(request.principal.service)
    ) {
      throw Object.assign(new Error("Admin service identity required"), { statusCode: 403 });
    }
  };

  app.get("/v1/admin/stt-reports", { preHandler: admin }, async (request) => {
    const { page, limit } = pageQuery.parse(request.query);
    const rows = await app.store.query(
      "SELECT * FROM stt_reports ORDER BY created_at DESC LIMIT $1 OFFSET $2",
      [limit, (page - 1) * limit],
    );
    return { reports: rows.rows, total: rows.rowCount ?? rows.rows.length, page, limit };
  });
  
  app.post(
    "/v1/admin/stt-reports/:report_id/process",
    { preHandler: admin },
    async (request, reply) => {
      const { report_id } = z.object({ report_id: z.coerce.number().int() }).parse(request.params);
      await app.store.query("UPDATE stt_reports SET status='processed' WHERE id=$1", [report_id]);
      return reply.status(204).send();
    },
  );
  
  app.get("/v1/admin/stt-eval/runs", { preHandler: admin }, async (request) => {
    const { page, limit } = pageQuery.parse(request.query);
    const rows = await app.store.query(
      `SELECT r.*, COUNT(i.id)::int AS total_samples,
       COUNT(i.id) FILTER (WHERE i.status='success')::int AS success_count
       FROM stt_eval_runs r LEFT JOIN stt_eval_items i ON i.run_id=r.id
       GROUP BY r.id ORDER BY r.created_at DESC LIMIT $1 OFFSET $2`,
      [limit, (page - 1) * limit],
    );
    const count = await app.store.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM stt_eval_runs",
    );
    return { runs: rows.rows, total: Number(count.rows[0]?.count ?? 0), page, limit };
  });
  
  app.get("/v1/admin/stt-eval/runs/:run_id", { preHandler: admin }, async (request) => {
    const { run_id } = z.object({ run_id: z.coerce.number().int() }).parse(request.params);
    const run = await app.store.query("SELECT * FROM stt_eval_runs WHERE id=$1", [run_id]);
    if (!run.rows[0])
      throw Object.assign(new Error("STT evaluation run not found"), { statusCode: 404 });
    return {
      ...run.rows[0],
      models: (
        await app.store.query(
          `SELECT provider, model, COUNT(*)::int AS total_samples,
           COUNT(*) FILTER (WHERE status='success')::int AS success_count,
           AVG(wer) AS avg_wer, AVG(cer) AS avg_cer, AVG(semantic_score) AS avg_semantic_score,
           AVG(latency_ms) AS avg_latency_ms
           FROM stt_eval_items WHERE run_id=$1 GROUP BY provider,model ORDER BY provider,model`,
          [run_id],
        )
      ).rows,
    };
  });
  
  app.get(
    "/v1/admin/stt-eval/runs/:run_id/model/:provider_name/:model_name",
    { preHandler: admin },
    async (request) => {
      const params = z
        .object({
          run_id: z.coerce.number().int(),
          provider_name: z.string(),
          model_name: z.string(),
        })
        .parse(request.params);
      return {
        items: (
          await app.store.query(
            "SELECT * FROM stt_eval_items WHERE run_id=$1 AND provider=$2 AND model=$3 ORDER BY id",
            [params.run_id, params.provider_name, params.model_name],
          )
        ).rows,
      };
    },
  );
  
  app.get("/v1/admin/stt-eval/latest", { preHandler: admin }, async () => ({
    latest_evals: Object.fromEntries(
      (
        await app.store.query<{
          provider: string;
          model: string;
          run_id: number;
          avg_wer: number | null;
          avg_cer: number | null;
          avg_semantic_score: number | null;
          avg_latency_ms: number | null;
          total_samples: number;
        }>(
          `SELECT provider,model,run_id,AVG(wer) AS avg_wer,AVG(cer) AS avg_cer,
           AVG(semantic_score) AS avg_semantic_score,AVG(latency_ms) AS avg_latency_ms,
           COUNT(*)::int AS total_samples FROM stt_eval_items
           WHERE run_id IN (SELECT MAX(run_id) FROM stt_eval_items GROUP BY provider,model)
           GROUP BY provider,model,run_id ORDER BY provider,model`,
        )
      ).rows.map((row) => [`${row.provider}/${row.model}`, row]),
    ),
  }));
  
  app.post("/v1/admin/stt-eval/run", { preHandler: admin }, async (request) => {
    const { models } = z
      .object({
        models: z
          .array(
            z.object({
              provider: z.enum(["chain", "openai", "gemini", "elevenlabs"]),
              model: z.string().min(1),
            }),
          )
          .min(1),
      })
      .parse(request.body);
    const runId = await sttEvaluation.createRun(models);
    return { status: "running", run_id: runId };
  });
  
  app.post("/v1/admin/stt-eval/items/:item_id/retest", { preHandler: admin }, async (request) => {
    const { item_id } = z
      .object({ item_id: z.coerce.number().int().positive() })
      .parse(request.params);
    await sttEvaluation.retest(item_id);
    return { status: "completed", item_id };
  });
  
  app.get("/v1/admin/stt-eval/gemini-models", { preHandler: admin }, () => ({
    models: [
      "google/gemini-3.1-pro-preview@low",
      "google/gemini-3.1-pro-preview@mid",
      "google/gemini-3.1-pro-preview@high",
    ],
  }));
  
  app.get(
    "/v1/admin/stt-eval/history/:provider_name/:model_name",
    { preHandler: admin },
    async (request) => {
      const params = z
        .object({ provider_name: z.string(), model_name: z.string() })
        .parse(request.params);
      return {
        history: (
          await app.store.query(
            "SELECT run_id,AVG(wer) AS wer,AVG(cer) AS cer,AVG(latency_ms) AS latency_ms FROM stt_eval_items WHERE provider=$1 AND model=$2 GROUP BY run_id ORDER BY run_id DESC",
            [params.provider_name, params.model_name],
          )
        ).rows,
      };
    },
  );
}
