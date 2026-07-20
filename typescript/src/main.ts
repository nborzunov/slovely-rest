import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { checkMigrationState, createDatabase } from "./database.js";
import { HowToSayService } from "./how-to-say-service.js";
import { LifecycleService } from "./lifecycle-service.js";
import { MessageService } from "./message-service.js";
import { PhraseService } from "./phrase-service.js";
import { scheduleMaintenance } from "./jobs.js";
import { createPlatformServices } from "./platform-services.js";
import { createRuntimeStt } from "./speech.js";
import { Store } from "./store.js";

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

const store = new Store(database.db, database.pool);
const services = createPlatformServices(database.pool, config, store);
const messageService = await MessageService.create(
  config,
  store,
  "prompts",
  fetch,
  async (purpose, result) => {
    await services.analytics.record("llm.request.completed", "slovely-rest", undefined, {
      purpose,
      requested_model: result.requestedModel,
      actual_model: result.actualModel,
      usage: result.usage,
    });
  },
);
const phraseService = await PhraseService.create(
  config,
  store,
  "prompts",
  fetch,
  async (result) => {
    await services.analytics.record("llm.request.completed", "slovely-rest", undefined, {
      purpose: "phrase",
      requested_model: result.requestedModel,
      actual_model: result.actualModel,
      usage: result.usage,
    });
  },
);
const howToSayService = await HowToSayService.create(
  config,
  store,
  "prompts",
  fetch,
  async (result) => {
    await services.analytics.record("llm.request.completed", "slovely-rest", undefined, {
      purpose: "how_to_say",
      requested_model: result.requestedModel,
      actual_model: result.actualModel,
      usage: result.usage,
    });
  },
);
const lifecycleService = new LifecycleService(
  store,
  phraseService,
  services.rollouts,
  services.subscriptions,
);
const stt = createRuntimeStt(config, (key, fallback) => services.runtimeConfig.get(key, fallback));

const app = createApp(config, database, {
  store,
  services,
  messageService,
  phraseService,
  howToSayService,
  lifecycleService,
  stt,
});
const stopMaintenance = scheduleMaintenance(app.store);
app.addHook("onClose", () => stopMaintenance());
app.addHook("onClose", async () => database.pool.end());
await app.listen({ host: "0.0.0.0", port: config.port });
