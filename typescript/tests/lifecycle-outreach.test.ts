import { describe, expect, it } from "vitest";

import { emptyLearnerMemory, type LearnerMemory } from "../src/learner-memory.js";
import { decideLifecycleOutreach } from "../src/lifecycle-decision.js";
import {
  formatLifecycleOutreachContext,
  outreachUsesHistoryTopics,
} from "../src/lifecycle-outreach.js";

describe("Lifecycle Day 7/30 outreach with Learner Memory", () => {
  const memory: LearnerMemory = {
    ...emptyLearnerMemory(),
    interests: ["hiking"],
    personalFacts: ["works at a bakery"],
    openThreads: [{ summary: "job interview prep", updatedAt: "2026-06-01T10:00:00.000Z" }],
  };

  it("keeps Day 1 and Day 3 eligible for recent context", () => {
    expect(outreachUsesHistoryTopics(1)).toBe(true);
    expect(outreachUsesHistoryTopics(3)).toBe(true);
  });

  it("keeps Day 7 and Day 30 history-topic-free even when Learner Memory exists", () => {
    expect(outreachUsesHistoryTopics(7)).toBe(false);
    expect(outreachUsesHistoryTopics(30)).toBe(false);
    const day7 = formatLifecycleOutreachContext({ day: 7, memory, recentHistoryTopics: ["visa"] });
    const day30 = formatLifecycleOutreachContext({
      day: 30,
      memory,
      recentHistoryTopics: ["visa"],
    });
    expect(day7).not.toContain("hiking");
    expect(day7).not.toContain("bakery");
    expect(day7).not.toContain("interview");
    expect(day7).not.toContain("visa");
    expect(day30).not.toContain("hiking");
    expect(day30).toMatch(/history-topic-free|ignore stale/i);
  });

  it("matches lifecycle decision ignoreStaleChatTopics flags", () => {
    const day7 = decideLifecycleOutreach({
      now: new Date("2026-03-22T09:00:00.000Z"),
      lastPracticeAt: new Date("2026-03-15T09:00:00.000Z"),
      inTreatment: true,
      practiceAvailable: true,
      day3CooldownUntil: null,
      day7CooldownUntil: null,
      promptsSentThisEpisode: {
        day1: true,
        day2: true,
        day3: true,
        day7: false,
        day30: false,
      },
    });
    expect(day7.kind).toBe("outreach");
    if (day7.kind !== "outreach") return;
    expect(day7.ignoreStaleChatTopics).toBe(true);
    expect(outreachUsesHistoryTopics(7)).toBe(false);
    expect(formatLifecycleOutreachContext({ day: 7, memory })).not.toContain("hiking");
  });
});
