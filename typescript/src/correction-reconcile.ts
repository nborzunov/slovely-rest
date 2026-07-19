export type CorrectionMistake = {
  span: string;
  fix: string;
  type: string;
  explanation: string;
  severity: "critical" | "minor";
  pattern?: string | null | undefined;
};

export type FluencyTip = {
  span: string;
  suggestion: string;
  explanation: string;
  pattern?: string | null | undefined;
};

export type CorrectionPayload = {
  original: string;
  corrected: string;
  mistakes: CorrectionMistake[];
  fluency_tip: FluencyTip | null;
};

function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

function containsNormalized(haystack: string, needle: string): boolean {
  const h = normalize(haystack);
  const n = normalize(needle);
  return n.length > 0 && h.includes(n);
}

function overlapsNormalized(a: string, b: string): boolean {
  const left = normalize(a);
  const right = normalize(b);
  if (!left || !right) return false;
  return left.includes(right) || right.includes(left);
}

export function fluencyTipConflictsWithMistakes(
  original: string,
  corrected: string,
  mistakes: CorrectionMistake[],
  tip: FluencyTip,
): boolean {
  if (!containsNormalized(original, tip.span)) return true;
  if (!containsNormalized(corrected, tip.suggestion)) return true;
  for (const mistake of mistakes) {
    if (overlapsNormalized(tip.span, mistake.span)) return true;
    if (overlapsNormalized(tip.span, mistake.fix)) return true;
    if (overlapsNormalized(tip.suggestion, mistake.span)) return true;
  }
  return false;
}

/** Drop fluency tips that rewrite mistake spans/fixes or disagree with corrected text. */
export function reconcileCorrection(value: CorrectionPayload): CorrectionPayload {
  const tip = value.fluency_tip;
  if (!tip) return { ...value, fluency_tip: null };
  if (fluencyTipConflictsWithMistakes(value.original, value.corrected, value.mistakes, tip)) {
    return { ...value, fluency_tip: null };
  }
  return value;
}
