import { describe, expect, it } from "vitest";

import { reconcileCorrection } from "../src/correction-reconcile.js";

describe("reconcileCorrection", () => {
  it("drops a fluency tip that rewrites a mistake fix", () => {
    const result = reconcileCorrection({
      original: "v redu sem, kaj ti?",
      corrected: "V redu sem, kaj pa ti?",
      mistakes: [
        {
          span: "kaj ti?",
          fix: "kaj pa ti?",
          type: "phrasing",
          explanation: "Add the particle pa.",
          severity: "minor",
        },
      ],
      fluency_tip: {
        span: "kaj pa ti?",
        suggestion: "pa ti?",
        explanation: "Shorter everyday form.",
        pattern: "Pa ti?",
      },
    });

    expect(result.fluency_tip).toBeNull();
    expect(result.mistakes).toHaveLength(1);
  });

  it("drops a fluency tip whose span is not in the learner original", () => {
    const result = reconcileCorrection({
      original: "Greš v trgovina.",
      corrected: "Greš v trgovino.",
      mistakes: [
        {
          span: "v trgovina",
          fix: "v trgovino",
          type: "case",
          explanation: "Accusative after v.",
          severity: "critical",
        },
      ],
      fluency_tip: {
        span: "v trgovino",
        suggestion: "v trgovino po kruh",
        explanation: "More specific.",
      },
    });

    expect(result.fluency_tip).toBeNull();
  });

  it("keeps a fluency tip on a different span from mistakes", () => {
    const tip = {
      span: "naredim kavo",
      suggestion: "skuham kavo",
      explanation: "Natural collocation.",
      pattern: "skuhati kavo",
    };
    const result = reconcileCorrection({
      original: "Jaz gre in naredim kavo.",
      corrected: "Jaz grem in skuham kavo.",
      mistakes: [
        {
          span: "gre",
          fix: "grem",
          type: "verb_form",
          explanation: "First person.",
          severity: "critical",
        },
      ],
      fluency_tip: tip,
    });

    expect(result.fluency_tip).toEqual(tip);
  });

  it("keeps a fluency-only tip when there are no mistakes", () => {
    const tip = {
      span: "Naredim kavo",
      suggestion: "Skuham kavo",
      explanation: "Natural collocation.",
      pattern: "skuhati kavo",
    };
    const result = reconcileCorrection({
      original: "Naredim kavo.",
      corrected: "Skuham kavo.",
      mistakes: [],
      fluency_tip: tip,
    });

    expect(result.fluency_tip).toEqual(tip);
  });
});
