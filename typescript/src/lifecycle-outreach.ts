import {
  formatLearnerMemoryForPrompt,
  hasRecentOpenThread,
  type LearnerMemory,
} from "./learner-memory.js";
import type { LifecyclePromptType } from "./lifecycle-decision.js";

export type LifecycleOutreachDay = 1 | 2 | 3 | 7 | 30;

export function lifecycleDayFromPromptType(promptType: LifecyclePromptType): LifecycleOutreachDay {
  switch (promptType) {
    case "day1":
      return 1;
    case "day2":
      return 2;
    case "day3":
      return 3;
    case "day7":
      return 7;
    case "day30":
      return 30;
  }
}

/** Day 7+ outreach ignores stale chat topics (and must not resurrect Learner Memory threads). */
export function outreachUsesHistoryTopics(day: LifecycleOutreachDay): boolean {
  return day === 1 || day === 2 || day === 3;
}

/**
 * Context block for proactive outreach prompts.
 * Day 7/30 stay history-topic-free even when Learner Memory is populated.
 */
export function formatLifecycleOutreachContext(input: {
  day: LifecycleOutreachDay;
  memory: LearnerMemory;
  recentHistoryTopics?: string[];
  now?: Date;
}): string {
  if (!outreachUsesHistoryTopics(input.day)) {
    return [
      `Lifecycle Day ${input.day} outreach is history-topic-free.`,
      "Ignore stale chat topics and do not reference Learner Memory open threads or old personal details.",
      "Offer a warm, low-pressure fresh start.",
    ].join(" ");
  }
  const topics = (input.recentHistoryTopics ?? []).filter((item) => item.trim());
  const parts = [
    formatLearnerMemoryForPrompt(input.memory, {
      allowExplicitCallback: hasRecentOpenThread(input.memory, input.now),
    }),
  ];
  if (topics.length) {
    parts.push(`Recent history topics (use lightly when natural): ${topics.join("; ")}`);
  }
  return parts.join("\n");
}
