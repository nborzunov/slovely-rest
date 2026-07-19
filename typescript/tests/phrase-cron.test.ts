import { describe, expect, it, vi } from "vitest";

import { triggerLifecycleOutreach } from "../src/phrase-cron.js";

describe("outreach cron", () => {
  it("calls the secured outreach trigger and exits after success", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ status: "ok", delivered: 3, localDate: "2026-07-19" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await triggerLifecycleOutreach(
      {
        SLOVELY_REST_URL: "http://slovely-rest.railway.internal:8080/",
        ADMIN_REST_API_TOKEN: "admin-token",
      },
      fetchImpl,
    );

    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      "http://slovely-rest.railway.internal:8080/v1/admin/outreach/trigger",
    );
    expect(fetchImpl.mock.calls[0]?.[1]).toEqual({
      method: "POST",
      headers: { authorization: "Bearer admin-token", accept: "application/json" },
    });
    expect(output).toHaveBeenCalledWith(
      "Lifecycle outreach job ok (delivered=3, localDate=2026-07-19)\n",
    );
    output.mockRestore();
  });

  it("normalizes bare Railway internal REST hostnames", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ status: "outside_window", delivered: 0, localDate: "2026-07-19" }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await triggerLifecycleOutreach(
      {
        SLOVELY_REST_URL: "slovely-rest.railway.internal",
        ADMIN_REST_API_TOKEN: "admin-token",
      },
      fetchImpl,
    );

    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      "http://slovely-rest.railway.internal:8080/v1/admin/outreach/trigger",
    );
    output.mockRestore();
  });

  it("fails the Railway execution when REST rejects the trigger", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("unauthorized", { status: 401 }));

    await expect(
      triggerLifecycleOutreach(
        { SLOVELY_REST_URL: "http://rest", ADMIN_REST_API_TOKEN: "wrong-token" },
        fetchImpl,
      ),
    ).rejects.toThrow("Lifecycle outreach delivery failed (401)");
  });
});
