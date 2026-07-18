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

export async function triggerPhraseOfTheDay(
  environment: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const config = schema.parse(environment);
  const baseUrl = normalizeRestUrl(config.SLOVELY_REST_URL);
  const response = await fetchImpl(`${baseUrl}/v1/admin/phrase-of-the-day/trigger`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.ADMIN_REST_API_TOKEN}`,
      accept: "application/json",
    },
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`Phrase generation failed (${response.status}): ${detail}`);
  }
  const phrase = z.object({ id: z.coerce.number().int().positive() }).parse(await response.json());
  process.stdout.write(`Phrase of the day generated (id=${phrase.id})\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await triggerPhraseOfTheDay();
}
