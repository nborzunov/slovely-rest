import { describe, expect, it, vi } from "vitest";

import { decideLifecycleOutreach } from "../src/lifecycle-decision.js";
import {
  buildLifecyclePackage,
  persistLifecyclePackage,
  type LifecyclePackageContent,
} from "../src/lifecycle-package.js";
import type { StorePort } from "../src/store.js";

function morningAt(isoDate: string): Date {
  const probe = new Date(`${isoDate}T12:00:00Z`);
  const offsetHours = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Europe/Ljubljana",
      timeZoneName: "shortOffset",
    })
      .formatToParts(probe)
      .find((part) => part.type === "timeZoneName")
      ?.value?.replace("GMT", "")
      .split(":")[0] ?? "1",
  );
  return new Date(`${isoDate}T${String(10 - offsetHours).padStart(2, "0")}:00:00.000Z`);
}

const content: LifecyclePackageContent = {
  phraseText: "Začeti znova",
  translation: "To start again",
  examples: ["Začniva znova. (Let's start again.)"],
  promptText: "Želiš nadaljevati najin pogovor?",
  premiumCardText: "✨ Continue with Premium\n\nSubscribe to keep chatting.",
  checkoutUrl: "https://checkout.example/premium",
  uiLang: "en",
};

describe("lifecycle packaging", () => {
  it("builds silent phrase + notifying prompt for paired days with one audible notification", () => {
    const decision = decideLifecycleOutreach({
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
    });
    if (decision.kind !== "outreach") throw new Error("expected outreach");
    const pkg = buildLifecyclePackage(decision, content);
    expect(pkg.modality).toBe("text");
    expect(pkg.bubbles).toEqual([
      {
        kind: "phrase",
        text: expect.stringContaining("Daily Phrase"),
        notify: false,
        modality: "text",
      },
      {
        kind: "prompt",
        text: "Želiš nadaljevati najin pogovor?",
        notify: true,
        modality: "text",
      },
    ]);
    expect(pkg.bubbles.filter((bubble) => bubble.notify)).toHaveLength(1);
    expect(pkg.bubbles[0]?.text).not.toContain("Tip:");
  });

  it("builds notifying phrase-only for Day 2", () => {
    const decision = decideLifecycleOutreach({
      now: morningAt("2026-03-16"),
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
    });
    if (decision.kind !== "outreach") throw new Error("expected outreach");
    const pkg = buildLifecyclePackage(decision, content);
    expect(pkg.bubbles).toEqual([
      {
        kind: "phrase",
        text: expect.stringContaining("Tip:"),
        notify: true,
        modality: "text",
      },
    ]);
  });

  it("adds Premium card as third bubble when quota is exhausted", () => {
    const decision = decideLifecycleOutreach({
      now: morningAt("2026-03-15"),
      lastPracticeAt: morningAt("2026-03-14"),
      inTreatment: true,
      practiceAvailable: false,
      day3CooldownUntil: null,
      day7CooldownUntil: null,
      promptsSentThisEpisode: {
        day1: false,
        day2: false,
        day3: false,
        day7: false,
        day30: false,
      },
    });
    if (decision.kind !== "outreach") throw new Error("expected outreach");
    const pkg = buildLifecyclePackage(decision, content);
    expect(pkg.bubbles).toHaveLength(3);
    expect(pkg.bubbles[2]).toEqual({
      kind: "premium_card",
      text: content.premiumCardText,
      notify: false,
      modality: "text",
      checkout_url: "https://checkout.example/premium",
    });
  });

  it("writes the package once to shared history and skips duplicates for the same local date", async () => {
    const recordAssistantTurn = vi.fn();
    const recordLifecyclePackage = vi.fn().mockResolvedValue({
      id: 9,
      userId: 11,
      localDate: "2026-03-15",
      promptType: "day1",
      packageType: "paired",
      bubbles: [],
      telegramDelivered: false,
    });
    const markLifecyclePromptSent = vi.fn();
    const store = {
      getLifecyclePackageForLocalDate: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 9 }),
      recordLifecyclePackage,
      recordAssistantTurn,
      markLifecyclePromptSent,
    } as unknown as StorePort;

    const decision = decideLifecycleOutreach({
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
    });
    if (decision.kind !== "outreach") throw new Error("expected outreach");
    const pkg = buildLifecyclePackage(decision, content);

    const first = await persistLifecyclePackage(store, {
      userId: 11,
      localDate: "2026-03-15",
      decision,
      pkg,
    });
    const second = await persistLifecyclePackage(store, {
      userId: 11,
      localDate: "2026-03-15",
      decision,
      pkg,
    });

    expect(first).toEqual({ id: 9, created: true });
    expect(second).toEqual({ id: 9, created: false });
    expect(recordLifecyclePackage).toHaveBeenCalledTimes(1);
    expect(recordAssistantTurn).toHaveBeenCalledTimes(2);
    expect(recordAssistantTurn).toHaveBeenNthCalledWith(1, 11, pkg.bubbles[0]?.text);
    expect(recordAssistantTurn).toHaveBeenNthCalledWith(2, 11, pkg.bubbles[1]?.text);
    expect(markLifecyclePromptSent).toHaveBeenCalledWith(11, "day1");
  });
});
