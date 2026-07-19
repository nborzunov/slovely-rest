export const LIFECYCLE_TIME_ZONE = "Europe/Ljubljana";
export const LIFECYCLE_MIN_GAP_HOURS = 12;
export const DAY3_COOLDOWN_DAYS = 14;
export const DAY7_COOLDOWN_DAYS = 30;
export const LIFECYCLE_FEATURE_KEY = "lifecycle_messaging";

export type LifecyclePromptType = "day1" | "day2" | "day3" | "day7" | "day30";

/** Domain outreach kind — Day 1 is Daily Continuation, not re-engagement. */
export type LifecycleOutreachKind =
  | "daily_continuation"
  | "daily_phrase"
  | "reengagement";

export type LifecyclePromptsSent = Record<LifecyclePromptType, boolean>;

export type LifecycleDecisionInput = {
  now: Date;
  lastPracticeAt: Date | null;
  inTreatment: boolean;
  practiceAvailable: boolean;
  day3CooldownUntil: Date | null;
  day7CooldownUntil: Date | null;
  promptsSentThisEpisode: LifecyclePromptsSent;
};

export type LifecycleOutreachDecision = {
  kind: "outreach";
  inactivityDay: number;
  promptType: LifecyclePromptType;
  outreachKind: LifecycleOutreachKind;
  packageType: "paired" | "phrase_only";
  phraseSilent: boolean;
  phraseIncludeTip: boolean;
  promptNotifying: boolean;
  allowRecentContext: boolean;
  allowYesterdayReference: boolean;
  ignoreStaleChatTopics: boolean;
  includePremiumCard: boolean;
  modality: "text";
};

export type LifecycleNoneDecision = {
  kind: "none";
  reason:
    | "no_practice"
    | "same_day"
    | "minimum_gap"
    | "already_sent"
    | "cooldown"
    | "holdout"
    | "no_slot";
};

export type LifecycleDecision = LifecycleOutreachDecision | LifecycleNoneDecision;

type CalendarDate = { year: number; month: number; day: number };

function ljubljanaParts(date: Date): CalendarDate & { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: LIFECYCLE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "0";
  return {
    year: Number(read("year")),
    month: Number(read("month")),
    day: Number(read("day")),
    hour: Number(read("hour") === "24" ? "0" : read("hour")),
    minute: Number(read("minute")),
  };
}

function toOrdinal({ year, month, day }: CalendarDate): number {
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function inactivityCalendarDays(lastPracticeAt: Date, now: Date): number {
  return toOrdinal(ljubljanaParts(now)) - toOrdinal(ljubljanaParts(lastPracticeAt));
}

function cooldownActive(until: Date | null, now: Date): boolean {
  return until !== null && until.getTime() > now.getTime();
}

function outreachKindFor(promptType: LifecyclePromptType): LifecycleOutreachKind {
  if (promptType === "day1") return "daily_continuation";
  if (promptType === "day2") return "daily_phrase";
  return "reengagement";
}

function buildOutreach(
  inactivityDay: number,
  promptType: LifecyclePromptType,
  practiceAvailable: boolean,
): LifecycleOutreachDecision {
  const packageType = promptType === "day2" ? "phrase_only" : "paired";
  const phraseOnly = packageType === "phrase_only";
  return {
    kind: "outreach",
    inactivityDay,
    promptType,
    outreachKind: outreachKindFor(promptType),
    packageType,
    phraseSilent: !phraseOnly,
    phraseIncludeTip: phraseOnly,
    promptNotifying: !phraseOnly,
    allowRecentContext: promptType === "day1" || promptType === "day2" || promptType === "day3",
    allowYesterdayReference: promptType === "day1",
    ignoreStaleChatTopics: promptType === "day7" || promptType === "day30",
    includePremiumCard: !phraseOnly && !practiceAvailable,
    modality: "text",
  };
}

function holdoutPhraseOnly(
  inactivityDay: number,
  promptsSentThisEpisode: LifecyclePromptsSent,
): LifecycleDecision {
  if (inactivityDay < 1 || inactivityDay > 3) return { kind: "none", reason: "holdout" };
  const promptType: LifecyclePromptType =
    inactivityDay === 1 ? "day1" : inactivityDay === 2 ? "day2" : "day3";
  if (promptsSentThisEpisode[promptType]) return { kind: "none", reason: "already_sent" };
  // Holdout keeps Daily Phrase-only behavior (no practice prompt / Premium card).
  return {
    ...buildOutreach(inactivityDay, "day2", true),
    inactivityDay,
    promptType,
    outreachKind: "daily_phrase",
  };
}

export function decideLifecycleOutreach(input: LifecycleDecisionInput): LifecycleDecision {
  const { now, lastPracticeAt, inTreatment, practiceAvailable, promptsSentThisEpisode } = input;
  if (!lastPracticeAt) return { kind: "none", reason: "no_practice" };

  const inactivityDay = inactivityCalendarDays(lastPracticeAt, now);
  if (inactivityDay <= 0) return { kind: "none", reason: "same_day" };

  const hoursSincePractice = (now.getTime() - lastPracticeAt.getTime()) / 3_600_000;
  if (hoursSincePractice < LIFECYCLE_MIN_GAP_HOURS) {
    return { kind: "none", reason: "minimum_gap" };
  }

  if (!inTreatment) return holdoutPhraseOnly(inactivityDay, promptsSentThisEpisode);

  if (inactivityDay === 30) {
    if (promptsSentThisEpisode.day30) return { kind: "none", reason: "already_sent" };
    return buildOutreach(inactivityDay, "day30", practiceAvailable);
  }

  if (inactivityDay >= 7 && inactivityDay <= 29) {
    if (promptsSentThisEpisode.day7) return { kind: "none", reason: "already_sent" };
    if (cooldownActive(input.day7CooldownUntil, now)) return { kind: "none", reason: "cooldown" };
    return buildOutreach(inactivityDay, "day7", practiceAvailable);
  }

  if (inactivityDay >= 3 && inactivityDay <= 6) {
    if (promptsSentThisEpisode.day3) return { kind: "none", reason: "already_sent" };
    if (cooldownActive(input.day3CooldownUntil, now)) return { kind: "none", reason: "cooldown" };
    return buildOutreach(inactivityDay, "day3", practiceAvailable);
  }

  if (inactivityDay === 2) {
    if (promptsSentThisEpisode.day2) return { kind: "none", reason: "already_sent" };
    return buildOutreach(inactivityDay, "day2", practiceAvailable);
  }

  if (inactivityDay === 1) {
    if (promptsSentThisEpisode.day1) return { kind: "none", reason: "already_sent" };
    return buildOutreach(inactivityDay, "day1", practiceAvailable);
  }

  return { kind: "none", reason: "no_slot" };
}

export function emptyPromptsSent(): LifecyclePromptsSent {
  return { day1: false, day2: false, day3: false, day7: false, day30: false };
}

export function cooldownUntilAfterReturn(
  promptType: "day3" | "day7",
  returnedAt: Date,
): Date {
  const days = promptType === "day3" ? DAY3_COOLDOWN_DAYS : DAY7_COOLDOWN_DAYS;
  return new Date(returnedAt.getTime() + days * 86_400_000);
}

export type LifecycleEpisodeEndResult = {
  lastPracticeAt: Date;
  promptsSentThisEpisode: LifecyclePromptsSent;
  day3CooldownUntil: Date | null;
  day7CooldownUntil: Date | null;
  resetCorrectionGuidance: boolean;
};

/** Only a successful Practice Turn ends an Inactivity Episode and starts return-based cooldowns. */
export function endInactivityEpisodeOnPracticeTurn(input: {
  practicedAt: Date;
  promptsSentThisEpisode: LifecyclePromptsSent;
  day3CooldownUntil: Date | null;
  day7CooldownUntil: Date | null;
}): LifecycleEpisodeEndResult {
  return {
    lastPracticeAt: input.practicedAt,
    promptsSentThisEpisode: emptyPromptsSent(),
    day3CooldownUntil: input.promptsSentThisEpisode.day3
      ? cooldownUntilAfterReturn("day3", input.practicedAt)
      : input.day3CooldownUntil,
    day7CooldownUntil: input.promptsSentThisEpisode.day7
      ? cooldownUntilAfterReturn("day7", input.practicedAt)
      : input.day7CooldownUntil,
    resetCorrectionGuidance: input.promptsSentThisEpisode.day30,
  };
}
