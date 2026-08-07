import type { FastifyInstance } from "fastify";
import type { RestConfig } from "./config.js";

import { registerPracticeRoutes } from "./presentation/routes/practice-routes.js";
import { registerSystemRoutes } from "./presentation/routes/system-routes.js";
import { registerUserRoutes } from "./presentation/routes/user-routes.js";
import { registerVoiceRoutes } from "./presentation/routes/voice-routes.js";

export function registerCoreRoutes(app: FastifyInstance, config: RestConfig): void {
  registerUserRoutes(app, config);
  registerPracticeRoutes(app, config);
  registerVoiceRoutes(app, config);
  registerSystemRoutes(app, config);
}
