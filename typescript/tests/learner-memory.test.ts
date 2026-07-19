import { describe, expect, it } from "vitest";

import {
  clearOpenThreads,
  compactLearnerMemory,
  emptyLearnerMemory,
  formatLearnerMemoryForPrompt,
  hasRecentOpenThread,
  LEARNER_MEMORY_LIST_CAP,
  mergeLearnerMemoryUpdate,
  type LearnerMemory,
} from "../src/learner-memory.js";

describe("Learner Memory", () => {
  it("formats compact structured context for silent personalization by default", () => {
    const memory: LearnerMemory = {
      interests: ["hiking"],
      goals: ["workplace Slovenian"],
      situations: ["office small talk"],
      personalFacts: ["works at a bakery in Ljubljana"],
      openThreads: [{ summary: "planning a weekend hike", updatedAt: "2026-07-18T10:00:00.000Z" }],
    };
    const formatted = formatLearnerMemoryForPrompt(memory, { allowExplicitCallback: false });
    expect(formatted).toContain("hiking");
    expect(formatted).toContain("workplace Slovenian");
    expect(formatted).toContain("works at a bakery in Ljubljana");
    expect(formatted).toMatch(/silent/i);
    expect(formatted).not.toMatch(/Explicit callback allowed/i);
  });

  it("allows explicit callbacks only when a natural cue or recent open thread is present", () => {
    const memory: LearnerMemory = {
      ...emptyLearnerMemory(),
      openThreads: [{ summary: "weekend hike plans", updatedAt: "2026-07-18T10:00:00.000Z" }],
      personalFacts: ["has a sister with a dog"],
    };
    const withCue = formatLearnerMemoryForPrompt(memory, { allowExplicitCallback: true });
    expect(withCue).toMatch(/open thread/i);
    expect(withCue).toMatch(/explicit callback/i);

    const silent = formatLearnerMemoryForPrompt(memory, { allowExplicitCallback: false });
    expect(silent).toMatch(/do not explicitly/i);
  });

  it("merges only durable explicit facts and replaces stale ones on clear correction", () => {
    const current: LearnerMemory = {
      interests: ["hiking"],
      goals: [],
      situations: [],
      personalFacts: ["works at a bakery"],
      openThreads: [{ summary: "bakery shift chat", updatedAt: "2026-07-01T10:00:00.000Z" }],
    };
    const next = mergeLearnerMemoryUpdate(current, {
      interests: ["hiking", "cooking"],
      personalFacts: ["works at a cafe"],
      removePersonalFacts: ["works at a bakery"],
      openThreads: [{ summary: "cafe weekend plans", updatedAt: "2026-07-19T10:00:00.000Z" }],
    });
    expect(next.interests).toEqual(["hiking", "cooking"]);
    expect(next.personalFacts).toEqual(["works at a cafe"]);
    expect(next.openThreads).toEqual([
      { summary: "cafe weekend plans", updatedAt: "2026-07-19T10:00:00.000Z" },
    ]);
  });

  it("clears open threads without wiping durable Learner Memory", () => {
    const current: LearnerMemory = {
      interests: ["travel"],
      goals: ["B1 speaking"],
      situations: ["doctor visits"],
      personalFacts: ["lives in Maribor"],
      openThreads: [{ summary: "visa paperwork", updatedAt: "2026-07-10T10:00:00.000Z" }],
    };
    const cleared = clearOpenThreads(current);
    expect(cleared.openThreads).toEqual([]);
    expect(cleared.interests).toEqual(["travel"]);
    expect(cleared.goals).toEqual(["B1 speaking"]);
    expect(cleared.personalFacts).toEqual(["lives in Maribor"]);
  });

  it("only treats open threads as recent when updatedAt is within the callback window", () => {
    const now = new Date("2026-07-19T12:00:00.000Z");
    const recent: LearnerMemory = {
      ...emptyLearnerMemory(),
      openThreads: [{ summary: "weekend hike", updatedAt: "2026-07-18T10:00:00.000Z" }],
    };
    const stale: LearnerMemory = {
      ...emptyLearnerMemory(),
      openThreads: [{ summary: "old visa chat", updatedAt: "2026-01-01T10:00:00.000Z" }],
    };
    expect(hasRecentOpenThread(recent, now)).toBe(true);
    expect(hasRecentOpenThread(stale, now)).toBe(false);
  });

  it("keeps Learner Memory compact by capping durable lists and open threads", () => {
    const bloated: LearnerMemory = {
      interests: Array.from({ length: LEARNER_MEMORY_LIST_CAP + 3 }, (_, i) => `interest-${i}`),
      goals: ["g1"],
      situations: [],
      personalFacts: Array.from({ length: LEARNER_MEMORY_LIST_CAP + 2 }, (_, i) => `fact-${i}`),
      openThreads: Array.from({ length: 5 }, (_, i) => ({
        summary: `thread-${i}`,
        updatedAt: `2026-07-${String(i + 10).padStart(2, "0")}T10:00:00.000Z`,
      })),
    };
    const compacted = compactLearnerMemory(bloated);
    expect(compacted.interests).toHaveLength(LEARNER_MEMORY_LIST_CAP);
    expect(compacted.personalFacts).toHaveLength(LEARNER_MEMORY_LIST_CAP);
    expect(compacted.openThreads).toHaveLength(3);
    expect(compacted.openThreads[0]?.summary).toBe("thread-4");
  });
});
