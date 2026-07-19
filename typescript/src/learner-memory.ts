export type OpenThread = {
  summary: string;
  updatedAt: string;
};

export type LearnerMemory = {
  interests: string[];
  goals: string[];
  situations: string[];
  personalFacts: string[];
  openThreads: OpenThread[];
};

export type LearnerMemoryUpdate = {
  interests?: string[];
  goals?: string[];
  situations?: string[];
  personalFacts?: string[];
  removePersonalFacts?: string[];
  openThreads?: OpenThread[];
};

export function emptyLearnerMemory(): LearnerMemory {
  return {
    interests: [],
    goals: [],
    situations: [],
    personalFacts: [],
    openThreads: [],
  };
}

function uniqTrimmed(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function mergeLearnerMemoryUpdate(
  current: LearnerMemory,
  update: LearnerMemoryUpdate,
): LearnerMemory {
  const remove = new Set(
    (update.removePersonalFacts ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean),
  );
  const personalFacts = uniqTrimmed([
    ...current.personalFacts.filter((fact) => !remove.has(fact.trim().toLowerCase())),
    ...(update.personalFacts ?? []),
  ]);
  return compactLearnerMemory({
    interests: uniqTrimmed([...current.interests, ...(update.interests ?? [])]),
    goals: uniqTrimmed([...current.goals, ...(update.goals ?? [])]),
    situations: uniqTrimmed([...current.situations, ...(update.situations ?? [])]),
    personalFacts,
    openThreads: update.openThreads ?? current.openThreads,
  });
}

export function clearOpenThreads(memory: LearnerMemory): LearnerMemory {
  return { ...memory, openThreads: [] };
}

/** Keep Learner Memory compact beyond the recent history window. */
export const LEARNER_MEMORY_LIST_CAP = 8;
export const LEARNER_MEMORY_OPEN_THREAD_CAP = 3;

function capList(values: readonly string[], max: number): string[] {
  if (values.length <= max) return [...values];
  return values.slice(values.length - max);
}

function capOpenThreads(threads: readonly OpenThread[], max: number): OpenThread[] {
  if (threads.length <= max) return [...threads];
  return [...threads]
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, max);
}

export function compactLearnerMemory(memory: LearnerMemory): LearnerMemory {
  return {
    interests: capList(memory.interests, LEARNER_MEMORY_LIST_CAP),
    goals: capList(memory.goals, LEARNER_MEMORY_LIST_CAP),
    situations: capList(memory.situations, LEARNER_MEMORY_LIST_CAP),
    personalFacts: capList(memory.personalFacts, LEARNER_MEMORY_LIST_CAP),
    openThreads: capOpenThreads(memory.openThreads, LEARNER_MEMORY_OPEN_THREAD_CAP),
  };
}

/** Open threads older than this are kept in memory but do not justify explicit callbacks. */
export const OPEN_THREAD_CALLBACK_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export function hasRecentOpenThread(
  memory: LearnerMemory,
  now = new Date(),
  maxAgeMs = OPEN_THREAD_CALLBACK_MAX_AGE_MS,
): boolean {
  const cutoff = now.getTime() - maxAgeMs;
  return memory.openThreads.some((thread) => {
    if (!thread.summary.trim()) return false;
    const updated = Date.parse(thread.updatedAt);
    if (Number.isNaN(updated)) return false;
    return updated >= cutoff;
  });
}

/**
 * Compact prompt block. Silent personalization is the default; explicit callbacks
 * are only invited when the caller has a natural current cue or recent open thread.
 */
export function formatLearnerMemoryForPrompt(
  memory: LearnerMemory,
  options: { allowExplicitCallback: boolean },
): string {
  const lines: string[] = ["Learner Memory (compact durable context beyond recent history):"];
  if (memory.interests.length) lines.push(`- Interests: ${memory.interests.join("; ")}`);
  if (memory.goals.length) lines.push(`- Goals: ${memory.goals.join("; ")}`);
  if (memory.situations.length) lines.push(`- Situations: ${memory.situations.join("; ")}`);
  if (memory.personalFacts.length) lines.push(`- Facts: ${memory.personalFacts.join("; ")}`);
  if (memory.openThreads.length) {
    lines.push(
      `- Open threads: ${memory.openThreads.map((thread) => thread.summary).join("; ")}`,
    );
  }
  if (lines.length === 1) {
    lines.push("- (empty)");
  }
  lines.push(
    "Use this memory silently by default: choose vocabulary, scenarios, and difficulty that fit — do not announce that you remember personal details.",
  );
  if (options.allowExplicitCallback) {
    lines.push(
      "Explicit callback allowed this turn: you may briefly reference a recent open thread or a detail the learner just brought up again, when it feels natural.",
    );
  } else {
    lines.push(
      "Do not explicitly recall, mention, or resurrect old personal details this turn.",
    );
  }
  return lines.join("\n");
}

export function allowExplicitMemoryCallback(input: {
  memory: LearnerMemory;
  userMessage: string;
  recentHistory: Array<{ role: string; content: string }>;
  now?: Date;
}): boolean {
  if (hasRecentOpenThread(input.memory, input.now)) return true;
  const haystack = [
    input.userMessage,
    ...input.recentHistory.map((item) => item.content),
  ]
    .join("\n")
    .toLowerCase();
  for (const fact of input.memory.personalFacts) {
    const tokens = fact
      .toLowerCase()
      .split(/\W+/)
      .filter((token) => token.length >= 4);
    if (tokens.some((token) => haystack.includes(token))) return true;
  }
  for (const interest of input.memory.interests) {
    if (interest.trim().length >= 3 && haystack.includes(interest.trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}
