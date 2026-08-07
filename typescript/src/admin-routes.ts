import type { FastifyInstance } from "fastify";
import type { RestConfig } from "./config.js";

import { registerAdminOutreachRoutes } from "./presentation/routes/admin-outreach-routes.js";
import { registerAdminSttRoutes } from "./presentation/routes/admin-stt-routes.js";
import { registerAdminSystemRoutes } from "./presentation/routes/admin-system-routes.js";
import { registerAdminUsersRoutes } from "./presentation/routes/admin-users-routes.js";

export function registerAdminRoutes(app: FastifyInstance, config: RestConfig): void {
  registerAdminSystemRoutes(app, config);
  registerAdminUsersRoutes(app, config);
  registerAdminSttRoutes(app, config);
  registerAdminOutreachRoutes(app, config);
}
