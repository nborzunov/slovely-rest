/** Lifetime Practice Turn counts that earn a one-time in-chat celebration. */
export const PRACTICE_MILESTONES = [50, 100, 250, 500, 1000, 2500, 5000] as const;

export type PracticeMilestone = (typeof PRACTICE_MILESTONES)[number];

/** Slovenian ordinal adjectives for conversational/learning text (not transactional). */
const MILESTONE_ORDINAL_SL: Record<PracticeMilestone, string> = {
  50: "petdeseti",
  100: "stoti",
  250: "dvestopetdeseti",
  500: "petstoti",
  1000: "tisoči",
  2500: "dvatisočpetstoti",
  5000: "pettisoči",
};

export function isPracticeMilestone(count: number): count is PracticeMilestone {
  return (PRACTICE_MILESTONES as readonly number[]).includes(count);
}

export function milestoneOrdinalSl(count: PracticeMilestone): string {
  return MILESTONE_ORDINAL_SL[count];
}

/**
 * Returns the milestone to celebrate for this successful Practice Turn, if any.
 * Each threshold is mentioned only once (tracked via celebrated list).
 */
export function milestoneToCelebrate(
  practiceTurnCount: number,
  celebrated: readonly number[],
): PracticeMilestone | null {
  if (!isPracticeMilestone(practiceTurnCount)) return null;
  if (celebrated.includes(practiceTurnCount)) return null;
  return practiceTurnCount;
}

/**
 * Milestone recognition counts as that turn's encouragement and must not stack
 * with a separate compliment. Returns whether lastEncouragementTurn should advance.
 */
export function milestoneConsumesEncouragement(milestone: PracticeMilestone | null): boolean {
  return milestone !== null;
}

/** Instruction injected into the conversation prompt when a milestone is due. */
export function milestonePromptInstruction(milestone: PracticeMilestone): string {
  const ordinal = milestoneOrdinalSl(milestone);
  return [
    `Practice Milestone: the learner just completed their ${ordinal} successful Practice Turn.`,
    `Mention this once warmly inside your Slovenian reply using the spelled-out ordinal "${ordinal}" (never digits).`,
    "This mention is this turn's encouragement — do not add a separate compliment or praise stack.",
    "Keep the usual single continuation hook after the milestone mention.",
  ].join(" ");
}
