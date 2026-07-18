import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { checkMigrationState, createDatabase } from "./database.js";
import { MessageService } from "./message-service.js";
import { PhraseService } from "./phrase-service.js";
import { scheduleMaintenance } from "./jobs.js";
import { createRuntimeStt } from "./speech.js";

try {
  process.loadEnvFile(".env.defaults");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
const config = loadConfig();
const database = createDatabase(config);
if (!(await checkMigrationState(database.pool))) {
  throw new Error(
    "Alembic migration state is missing; run the existing Python migrations before cutover",
  );
}
const app = createApp(config, database);
app.decorate(
  "messageService",
  await MessageService.create(config, app.store, "prompts", fetch, async (purpose, result) => {
    await app.services.analytics.record("llm.request.completed", "slovely-rest", undefined, {
      purpose,
      requested_model: result.requestedModel,
      actual_model: result.actualModel,
      usage: result.usage,
    });
  }),
);
app.decorate(
  "phraseService",
  await PhraseService.create(config, app.store, "prompts", fetch, async (result) => {
    await app.services.analytics.record("llm.request.completed", "slovely-rest", undefined, {
      purpose: "phrase",
      requested_model: result.requestedModel,
      actual_model: result.actualModel,
      usage: result.usage,
    });
  }),
);
app.decorate(
  "stt",
  createRuntimeStt(config, (key, fallback) => app.services.runtimeConfig.get(key, fallback)),
);
const stopMaintenance = scheduleMaintenance(app.store);
app.addHook("onClose", () => stopMaintenance());
app.addHook("onClose", async () => database.pool.end());
await app.listen({ host: "0.0.0.0", port: config.port });

declare module "fastify" {
  interface FastifyInstance {
    messageService: MessageService;
    phraseService: PhraseService;
    stt: ReturnType<typeof createRuntimeStt>;
  }
}
