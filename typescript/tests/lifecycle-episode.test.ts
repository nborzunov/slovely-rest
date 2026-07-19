import { describe, expect, it } from "vitest";

import { endInactivityEpisodeOnPracticeTurn } from "../src/lifecycle-decision.js";

describe("endInactivityEpisodeOnPracticeTurn", () => {
  it("resets episode prompts and starts Day 3/7 return-based cooldowns when those prompts were sent", () => {
    const practicedAt = new Date("2026-03-20T12:00:00Z");
    const result = endInactivityEpisodeOnPracticeTurn({
      practicedAt,
      promptsSentThisEpisode: {
        day1: true,
        day2: true,
        day3: true,
        day7: true,
        day30: false,
      },
      day3CooldownUntil: null,
      day7CooldownUntil: null,
    });
    expect(result).toEqual({
      lastPracticeAt: practicedAt,
      promptsSentThisEpisode: {
        day1: false,
        day2: false,
        day3: false,
        day7: false,
        day30: false,
      },
      day3CooldownUntil: new Date(practicedAt.getTime() + 14 * 86_400_000),
      day7CooldownUntil: new Date(practicedAt.getTime() + 30 * 86_400_000),
      resetCorrectionGuidance: false,
    });
  });

  it("does not start cooldowns when Day 3/7 were not sent, and resets guidance after Day 30 return", () => {
    const practicedAt = new Date("2026-04-15T12:00:00Z");
    const existingDay3 = new Date("2026-05-01T12:00:00Z");
    const result = endInactivityEpisodeOnPracticeTurn({
      practicedAt,
      promptsSentThisEpisode: {
        day1: false,
        day2: false,
        day3: false,
        day7: false,
        day30: true,
      },
      day3CooldownUntil: existingDay3,
      day7CooldownUntil: null,
    });
    expect(result.day3CooldownUntil).toEqual(existingDay3);
    expect(result.day7CooldownUntil).toBeNull();
    expect(result.resetCorrectionGuidance).toBe(true);
  });
});
