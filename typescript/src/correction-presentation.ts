export type CorrectionDisplay = "card" | "none" | "transcription" | "unavailable";

export type PresentedMistake = {
  span: string;
  fix: string;
  type: string;
  explanation: string;
  severity: "critical" | "minor";
  pattern?: string | null;
};

export type PresentedFluencyTip = {
  span: string;
  suggestion: string;
  explanation: string;
  pattern?: string | null;
} | null;

export type PresentedCorrection = {
  original: string;
  corrected: string;
  mistakes: PresentedMistake[];
  fluency_tip: PresentedFluencyTip;
  show_repeat_tip: boolean;
};

/** Triangular cadence: 1, 3, 6, 10, 15, … */
export function isSpacedExplanationOccurrence(occurrence: number): boolean {
  if (occurrence < 1) return false;
  let sum = 0;
  for (let i = 1; sum < occurrence; i += 1) {
    sum += i;
    if (sum === occurrence) return true;
  }
  return false;
}

export function shortenExplanation(explanation: string): string {
  const trimmed = explanation.trim();
  if (!trimmed) return "";
  const match = /^[^.!?]+[.!?]?/.exec(trimmed);
  const first = (match?.[0] ?? trimmed).trim();
  if (first.length <= 120) return first;
  return `${first.slice(0, 117).trimEnd()}…`;
}

export function patternKeyForMistake(mistake: {
  pattern?: string | null | undefined;
  type: string;
  span: string;
}): string {
  const explicit = mistake.pattern?.trim();
  if (explicit) return explicit;
  return `${mistake.type}.${mistake.span.trim().toLowerCase().replace(/\s+/g, "_")}`;
}

export function patternKeyForFluency(tip: {
  pattern?: string | null | undefined;
  span: string;
  suggestion: string;
}): string {
  const explicit = tip.pattern?.trim();
  if (explicit) return explicit;
  return `fluency.${tip.span.trim().toLowerCase().replace(/\s+/g, "_")}`;
}

export type PatternRecord = {
  occurrenceCount: number;
  firstExplanation: string | null;
};

export function presentMistakeExplanation(
  occurrence: number,
  liveExplanation: string,
  storedFirstExplanation: string | null,
): string {
  if (!isSpacedExplanationOccurrence(occurrence)) return "";
  if (occurrence === 1) return liveExplanation;
  const source = storedFirstExplanation?.trim() || liveExplanation;
  return shortenExplanation(source);
}

export function presentFluencyExplanation(
  occurrence: number,
  liveExplanation: string,
  storedFirstExplanation: string | null,
): string {
  return presentMistakeExplanation(occurrence, liveExplanation, storedFirstExplanation);
}

/** Encouragement may appear when at least 10 turns since the last one (or never yet). */
export function encouragementAllowed(
  practiceTurnCount: number,
  lastEncouragementTurn: number,
): boolean {
  if (lastEncouragementTurn <= 0) return practiceTurnCount >= 1;
  return practiceTurnCount - lastEncouragementTurn >= 10;
}
