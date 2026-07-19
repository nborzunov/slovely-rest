import { describe, expect, it, vi } from "vitest";

import { runMaintenance } from "../src/jobs.js";
import type { Store } from "../src/store.js";

describe("maintenance", () => {
  it("removes integration errors older than seven days", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    await runMaintenance({ query } as unknown as StorePort);
    expect(query).toHaveBeenCalledWith(
      "DELETE FROM integration_errors WHERE created_at < NOW() - INTERVAL '7 days'",
    );
  });
});
