import { describe, expect, it } from "vitest";

import {
  LIFECYCLE_MIN_GAP_HOURS,
  decideLifecycleOutreach,
  type LifecycleDecisionInput,
} from "../src/lifecycle-decision.js";

const LJUBLJANA = "Europe/Ljubljana";

/** 10:00 Europe/Ljubljana on the given calendar day (handles CET/CEST). */
function morningAt(isoDate: string): Date {
  const probe = new Date(`${isoDate}T12:00:00Z`);
  const offsetHours = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: LJUBLJANA,
      timeZoneName: "shortOffset",
    })
      .formatToParts(probe)
      .find((part) => part.type === "timeZoneName")
      ?.value?.replace("GMT", "")
      .split(":")[0] ?? "1",
  );
  return new Date(`${isoDate}T${String(10 - offsetHours).padStart(2, "0")}:00:00.000Z`);
}

function hoursBefore(date: Date, hours: number): Date {
  return new Date(date.getTime() - hours * 3_600_000);
}

function baseInput(overrides: Partial<LifecycleDecisionInput> = {}): LifecycleDecisionInput {
  return {
    now: morningAt("2026-03-15"),
    lastPracticeAt: morningAt("2026-03-14"),
    inTreatment: true,
    practiceAvailable: true,
    day3CooldownUntil: null,
    day7CooldownUntil: null,
    promptsSentThisEpisode: {
      day1: false,
      day2: false,
      day3: false,
      day7: false,
      day30: false,
    },
    ...overrides,
  };
}

describe("decideLifecycleOutreach", () => {
  it("classifies exact Day 1 as Daily Continuation with silent phrase + notifying prompt", () => {
    const decision = decideLifecycleOutreach(baseInput());
    expect(decision).toEqual({
      kind: "outreach",
      inactivityDay: 1,
      promptType: "day1",
      outreachKind: "daily_continuation",
      packageType: "paired",
      phraseSilent: true,
      phraseIncludeTip: false,
      promptNotifying: true,
      allowRecentContext: true,
      allowYesterdayReference: true,
      ignoreStaleChatTopics: false,
      includePremiumCard: false,
      modality: "text",
    });
  });

  it("suppresses Day 1 when fewer than the minimum hours have passed since late-night practice", () => {
    const now = morningAt("2026-03-15");
    const decision = decideLifecycleOutreach(
      baseInput({
        now,
        lastPracticeAt: hoursBefore(now, LIFECYCLE_MIN_GAP_HOURS - 1),
      }),
    );
    expect(decision).toEqual({ kind: "none", reason: "minimum_gap" });
  });

  it("allows Day 1 when the minimum gap after late-night practice is met", () => {
    const now = morningAt("2026-03-15");
    const decision = decideLifecycleOutreach(
      baseInput({
        now,
        lastPracticeAt: hoursBefore(now, LIFECYCLE_MIN_GAP_HOURS),
      }),
    );
    expect(decision).toMatchObject({ kind: "outreach", promptType: "day1" });
  });

  it("classifies Day 2 as notifying phrase-only", () => {
    const decision = decideLifecycleOutreach(
      baseInput({
        now: morningAt("2026-03-16"),
        lastPracticeAt: morningAt("2026-03-14"),
      }),
    );
    expect(decision).toEqual({
      kind: "outreach",
      inactivityDay: 2,
      promptType: "day2",
      outreachKind: "daily_phrase",
      packageType: "phrase_only",
      phraseSilent: false,
      phraseIncludeTip: true,
      promptNotifying: false,
      allowRecentContext: true,
      allowYesterdayReference: false,
      ignoreStaleChatTopics: false,
      includePremiumCard: false,
      modality: "text",
    });
  });

  it("classifies Day 3 window (days 3–6) as paired re-engagement when eligible", () => {
    const decision = decideLifecycleOutreach(
      baseInput({
        now: morningAt("2026-03-18"),
        lastPracticeAt: morningAt("2026-03-14"),
      }),
    );
    expect(decision).toMatchObject({
      kind: "outreach",
      inactivityDay: 4,
      promptType: "day3",
      outreachKind: "reengagement",
      packageType: "paired",
      phraseSilent: true,
      allowRecentContext: true,
      allowYesterdayReference: false,
      ignoreStaleChatTopics: false,
    });
  });

  it("skips Day 3 while return-based cooldown is active and sends nothing on days 4–6", () => {
    const decision = decideLifecycleOutreach(
      baseInput({
        now: morningAt("2026-03-18"),
        lastPracticeAt: morningAt("2026-03-14"),
        day3CooldownUntil: morningAt("2026-03-20"),
      }),
    );
    expect(decision).toEqual({ kind: "none", reason: "cooldown" });
  });

  it("classifies Day 7 window (days 7–29) and ignores stale chat topics", () => {
    const decision = decideLifecycleOutreach(
      baseInput({
        now: morningAt("2026-03-24"),
        lastPracticeAt: morningAt("2026-03-14"),
      }),
    );
    expect(decision).toMatchObject({
      kind: "outreach",
      inactivityDay: 10,
      promptType: "day7",
      packageType: "paired",
      ignoreStaleChatTopics: true,
      allowRecentContext: false,
      allowYesterdayReference: false,
    });
  });

  it("skips Day 7 while return-based 30-day cooldown is active until Day 30", () => {
    const decision = decideLifecycleOutreach(
      baseInput({
        now: morningAt("2026-03-24"),
        lastPracticeAt: morningAt("2026-03-14"),
        day7CooldownUntil: morningAt("2026-04-10"),
      }),
    );
    expect(decision).toEqual({ kind: "none", reason: "cooldown" });
  });

  it("classifies exact Day 30 with no cross-episode cooldown requirement", () => {
    const decision = decideLifecycleOutreach(
      baseInput({
        now: morningAt("2026-04-13"),
        lastPracticeAt: morningAt("2026-03-14"),
        day7CooldownUntil: morningAt("2026-05-01"),
      }),
    );
    expect(decision).toMatchObject({
      kind: "outreach",
      inactivityDay: 30,
      promptType: "day30",
      packageType: "paired",
      ignoreStaleChatTopics: true,
    });
  });

  it("sends only one of each prompt type per Inactivity Episode", () => {
    const decision = decideLifecycleOutreach(
      baseInput({
        promptsSentThisEpisode: {
          day1: true,
          day2: false,
          day3: false,
          day7: false,
          day30: false,
        },
      }),
    );
    expect(decision).toEqual({ kind: "none", reason: "already_sent" });
  });

  it("adds a Premium card for quota-exhausted learners on paired days", () => {
    const decision = decideLifecycleOutreach(baseInput({ practiceAvailable: false }));
    expect(decision).toMatchObject({
      kind: "outreach",
      packageType: "paired",
      includePremiumCard: true,
    });
  });

  it("keeps Day 2 as phrase-only without Premium card even when quota is exhausted", () => {
    const decision = decideLifecycleOutreach(
      baseInput({
        now: morningAt("2026-03-16"),
        lastPracticeAt: morningAt("2026-03-14"),
        practiceAvailable: false,
      }),
    );
    expect(decision).toMatchObject({
      kind: "outreach",
      promptType: "day2",
      packageType: "phrase_only",
      includePremiumCard: false,
    });
  });

  it("uses holdout phrase-only behavior for Recently Active learners and skips re-engagement", () => {
    const day1 = decideLifecycleOutreach(baseInput({ inTreatment: false }));
    expect(day1).toMatchObject({
      kind: "outreach",
      promptType: "day1",
      packageType: "phrase_only",
      phraseSilent: false,
      phraseIncludeTip: true,
    });

    const day3 = decideLifecycleOutreach(
      baseInput({
        inTreatment: false,
        now: morningAt("2026-03-17"),
        lastPracticeAt: morningAt("2026-03-14"),
      }),
    );
    expect(day3).toMatchObject({
      kind: "outreach",
      promptType: "day3",
      packageType: "phrase_only",
      phraseSilent: false,
    });

    const day7 = decideLifecycleOutreach(
      baseInput({
        inTreatment: false,
        now: morningAt("2026-03-24"),
        lastPracticeAt: morningAt("2026-03-14"),
      }),
    );
    expect(day7).toEqual({ kind: "none", reason: "holdout" });
  });

  it("returns none when there is no prior Practice Turn", () => {
    expect(decideLifecycleOutreach(baseInput({ lastPracticeAt: null }))).toEqual({
      kind: "none",
      reason: "no_practice",
    });
  });

  it("returns none on the calendar day of the Practice Turn (Day 0)", () => {
    const now = morningAt("2026-03-15");
    expect(
      decideLifecycleOutreach(
        baseInput({
          now,
          lastPracticeAt: hoursBefore(now, 2),
        }),
      ),
    ).toEqual({ kind: "none", reason: "same_day" });
  });
});
