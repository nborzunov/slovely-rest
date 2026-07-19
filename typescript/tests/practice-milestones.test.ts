import { describe, expect, it } from "vitest";

import {
  encouragementAllowed,
  milestoneOrdinalSl,
  milestonePromptInstruction,
  milestoneToCelebrate,
  PRACTICE_MILESTONES,
} from "../src/practice-milestones.js";

describe("Practice Milestones", () => {
  it("uses the locked lifetime thresholds", () => {
    expect(PRACTICE_MILESTONES).toEqual([50, 100, 250, 500, 1000, 2500, 5000]);
  });

  it("celebrates a threshold exactly once when the Practice Turn count hits it", () => {
    expect(milestoneToCelebrate(50, [])).toBe(50);
    expect(milestoneToCelebrate(50, [50])).toBeNull();
    expect(milestoneToCelebrate(49, [])).toBeNull();
    expect(milestoneToCelebrate(100, [50])).toBe(100);
  });

  it("catches up the smallest uncelebrated milestone when the counter is already past it", () => {
    expect(milestoneToCelebrate(55, [])).toBe(50);
    expect(milestoneToCelebrate(55, [50])).toBeNull();
    expect(milestoneToCelebrate(250, [50, 100])).toBe(250);
  });

  it("spells out ordinals for conversational learning text", () => {
    expect(milestoneOrdinalSl(50)).toBe("petdeseti");
    expect(milestoneOrdinalSl(100)).toBe("stoti");
    expect(milestoneOrdinalSl(1000)).toBe("tisoči");
    expect(milestonePromptInstruction(100)).toContain("stoti");
    expect(milestonePromptInstruction(100)).not.toMatch(/\b100\b/);
    expect(milestonePromptInstruction(100)).toMatch(/encouragement/i);
  });

  it("gates earned encouragement with a cooldown and treats milestones as that turn's encouragement", () => {
    expect(encouragementAllowed(1, 0)).toBe(true);
    expect(encouragementAllowed(5, 1)).toBe(false);
    expect(encouragementAllowed(11, 1)).toBe(true);
    expect(milestoneToCelebrate(50, [])).not.toBeNull();
  });
});
