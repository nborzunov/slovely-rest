import type { components } from "./generated/api.js";

export type CorrectionDisplay = components["schemas"]["MessageApiResponse"]["correction_display"];
export type PresentedCorrection = components["schemas"]["CorrectionResult"] & {
  mistakes: NonNullable<components["schemas"]["CorrectionResult"]["mistakes"]>;
  fluency_tip: components["schemas"]["FluencyTip"] | null;
  show_repeat_tip: boolean;
  score?: number | undefined;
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

export function patternKeyFor(
  kind: "mistake" | "fluency",
  input: { pattern?: string | null | undefined; type?: string; span: string },
): string {
  // Always separate spelling and word choice by the exact word (text matching)
  if (kind === "mistake" && (input.type === "spelling" || input.type === "word_choice")) {
    return `${input.type}.${input.span.trim().toLowerCase().replace(/\s+/g, "_")}`;
  }

  const explicit = input.pattern?.trim();
  if (explicit) return explicit;
  
  if (kind === "fluency") {
    return `fluency.${input.span.trim().toLowerCase().replace(/\s+/g, "_")}`;
  }
  
  // Group broadly by error type instead of text matching
  return input.type ?? "other";
}

export function presentExplanation(
  occurrence: number,
  liveExplanation: string,
  storedFirstExplanation: string | null,
  alwaysShow: boolean = false,
): string {
  if (alwaysShow) return liveExplanation;
  if (!isSpacedExplanationOccurrence(occurrence)) return "";
  if (occurrence === 1) return liveExplanation;
  const source = storedFirstExplanation?.trim() || liveExplanation;
  return shortenExplanation(source);
}
