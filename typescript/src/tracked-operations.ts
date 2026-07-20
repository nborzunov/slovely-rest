export const TRACKED_OPERATION_CATALOG = [
  { key: "stt", label: "STT" },
  { key: "correction", label: "Correction" },
  { key: "conversation", label: "Conversation" },
  { key: "tts", label: "TTS" },
  { key: "how_to_say", label: "How-to-Say" },
  { key: "opener", label: "Opener" },
  { key: "daily_phrase_generation", label: "Daily Phrase generation" },
  { key: "subscription_checkout", label: "Subscription checkout" },
] as const;

export type TrackedOperationKey = (typeof TRACKED_OPERATION_CATALOG)[number]["key"];

export type OperationAttemptStatus = "started" | "success" | "fail";

export type OperationAttemptInput = {
  userId?: number | null;
  operation: TrackedOperationKey;
  status: OperationAttemptStatus;
  errorMessage?: string | null;
  details?: Record<string, unknown>;
};

export type FinalizeOperationAttemptInput = {
  operation: TrackedOperationKey;
  status: "success" | "fail";
  sessionId?: string;
  userId?: number | null;
  errorMessage?: string | null;
  details?: Record<string, unknown>;
};

export type ReliabilityOperationSummary = {
  operation: string;
  label: string;
  attempts: number;
  successes: number;
  failures: number;
  success_rate: number | null;
};

export type ReliabilityFailure = {
  id: number;
  user_id: number | null;
  operation: string;
  error_message: string | null;
  details: Record<string, unknown>;
  created_at: string;
};

export function successRate(successes: number, attempts: number): number | null {
  if (attempts === 0) return null;
  return Math.round((successes / attempts) * 1000) / 1000;
}

export function emptyReliabilityCatalog(): ReliabilityOperationSummary[] {
  return TRACKED_OPERATION_CATALOG.map((item) => ({
    operation: item.key,
    label: item.label,
    attempts: 0,
    successes: 0,
    failures: 0,
    success_rate: null,
  }));
}

export function mergeReliabilityCounts(
  counts: Array<{
    operation: string;
    attempts: number;
    successes: number;
    failures: number;
  }>,
): ReliabilityOperationSummary[] {
  const byKey = new Map(counts.map((row) => [row.operation, row]));
  return TRACKED_OPERATION_CATALOG.map((item) => {
    const row = byKey.get(item.key);
    const attempts = row?.attempts ?? 0;
    const successes = row?.successes ?? 0;
    const failures = row?.failures ?? 0;
    return {
      operation: item.key,
      label: item.label,
      attempts,
      successes,
      failures,
      success_rate: successRate(successes, attempts),
    };
  });
}
