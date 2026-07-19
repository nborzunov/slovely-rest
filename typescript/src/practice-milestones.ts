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

export function parseCelebratedMilestones(value: unknown): PracticeMilestone[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is PracticeMilestone => isPracticeMilestone(item));
}

/**
 * Returns the next uncelebrated milestone at or below the current Practice Turn count.
 * Celebrates catch-up for counters that already passed a threshold without a mention.
 * Each threshold is mentioned only once.
 */
export function milestoneToCelebrate(
  practiceTurnCount: number,
  celebrated: readonly PracticeMilestone[],
): PracticeMilestone | null {
  const celebratedSet = new Set<number>(celebrated);
  for (const milestone of PRACTICE_MILESTONES) {
    if (celebratedSet.has(milestone)) continue;
    if (practiceTurnCount >= milestone) return milestone;
  }
  return null;
}

/** A due Practice Milestone fills the encouragement slot for that turn. */
export function milestoneConsumesEncouragement(
  milestone: PracticeMilestone | null,
): boolean {
  return milestone !== null;
}

/** Encouragement may appear when at least 10 turns since the last one (or never yet). */
export function encouragementAllowed(
  practiceTurnCount: number,
  lastEncouragementTurn: number,
): boolean {
  if (lastEncouragementTurn <= 0) return practiceTurnCount >= 1;
  return practiceTurnCount - lastEncouragementTurn >= 10;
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
