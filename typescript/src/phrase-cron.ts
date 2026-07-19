import { z } from "zod";

const schema = z.object({
  SLOVELY_REST_URL: z.string().min(1),
  ADMIN_REST_API_TOKEN: z.string().min(1),
});

function normalizeRestUrl(value: string): string {
  let restUrl = value.trim().replace(/\/$/, "");
  if (!restUrl.includes("://")) restUrl = `http://${restUrl}`;
  const url = new URL(restUrl);
  if (url.hostname.endsWith(".railway.internal") && !url.port) url.port = "8080";
  return url.toString().replace(/\/$/, "");
}

export async function triggerLifecycleOutreach(
  environment: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const config = schema.parse(environment);
  const baseUrl = normalizeRestUrl(config.SLOVELY_REST_URL);
  const response = await fetchImpl(`${baseUrl}/v1/admin/outreach/trigger`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.ADMIN_REST_API_TOKEN}`,
      accept: "application/json",
    },
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`Lifecycle outreach delivery failed (${response.status}): ${detail}`);
  }
  const result = z
    .object({
      status: z.enum(["ok", "outside_window"]),
      delivered: z.number().int().nonnegative(),
      localDate: z.string(),
    })
    .parse(await response.json());
  process.stdout.write(
    `Lifecycle outreach job ${result.status} (delivered=${result.delivered}, localDate=${result.localDate})\n`,
  );
}

/** @deprecated Prefer triggerLifecycleOutreach */
export const triggerPhraseOfTheDay = triggerLifecycleOutreach;

if (import.meta.url === `file://${process.argv[1]}`) {
  await triggerLifecycleOutreach();
}
