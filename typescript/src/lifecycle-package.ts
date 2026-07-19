import type {
  LifecycleOutreachDecision,
  LifecycleOutreachKind,
  LifecyclePromptType,
} from "./lifecycle-decision.js";
import { formatDailyPhraseCard } from "./phrase-service.js";
import type { Store } from "./store.js";

export type LifecyclePackageContent = {
  phraseText: string;
  translation: string;
  examples: string[];
  promptText: string;
  premiumCardText: string;
  checkoutUrl: string | null;
  uiLang: string;
  phraseId?: number;
};

export type LifecycleBubble = {
  kind: "phrase" | "prompt" | "premium_card";
  text: string;
  notify: boolean;
  modality: "text";
  phrase_id?: number;
  checkout_url?: string | null;
};

export type LifecyclePackage = {
  modality: "text";
  outreachKind: LifecycleOutreachKind;
  bubbles: LifecycleBubble[];
};

export function buildLifecyclePackage(
  decision: LifecycleOutreachDecision,
  content: LifecyclePackageContent,
): LifecyclePackage {
  const phraseBubble: LifecycleBubble = {
    kind: "phrase",
    text: formatDailyPhraseCard({
      phraseText: content.phraseText,
      translation: content.translation,
      examples: content.examples,
      includeTip: decision.phraseIncludeTip,
      uiLang: content.uiLang,
    }),
    notify: !decision.phraseSilent,
    modality: "text",
  };
  if (content.phraseId !== undefined) phraseBubble.phrase_id = content.phraseId;
  const bubbles: LifecycleBubble[] = [phraseBubble];

  if (decision.packageType === "paired") {
    bubbles.push({
      kind: "prompt",
      text: content.promptText,
      notify: decision.promptNotifying,
      modality: "text",
    });
  }

  if (decision.includePremiumCard) {
    bubbles.push({
      kind: "premium_card",
      text: content.premiumCardText,
      notify: false,
      modality: "text",
      checkout_url: content.checkoutUrl,
    });
  }

  return { modality: "text", outreachKind: decision.outreachKind, bubbles };
}

export async function persistLifecyclePackage(
  store: Pick<
    Store,
    | "getLifecyclePackageForLocalDate"
    | "recordLifecyclePackage"
    | "appendHistory"
    | "markLifecyclePromptSent"
  >,
  input: {
    userId: number;
    localDate: string;
    decision: LifecycleOutreachDecision;
    pkg: LifecyclePackage;
  },
): Promise<{ id: number; created: boolean }> {
  const existing = await store.getLifecyclePackageForLocalDate(input.userId, input.localDate);
  if (existing) return { id: existing.id, created: false };

  const recorded = await store.recordLifecyclePackage({
    userId: input.userId,
    localDate: input.localDate,
    promptType: input.decision.promptType,
    packageType: input.decision.packageType,
    bubbles: input.pkg.bubbles,
    ignoreStaleChatTopics: input.decision.ignoreStaleChatTopics,
  });

  for (const bubble of input.pkg.bubbles) {
    await store.appendHistory(input.userId, "assistant", bubble.text);
  }
  await store.markLifecyclePromptSent(input.userId, input.decision.promptType);
  return { id: recorded.id, created: true };
}

export type RecordedLifecyclePackage = {
  id: number;
  userId: number;
  localDate: string;
  promptType: LifecyclePromptType;
  packageType: "paired" | "phrase_only";
  bubbles: LifecycleBubble[];
  telegramDelivered: boolean;
};

/** Learner-facing prompt copy, choosing yesterday / recent-context / fresh variants. */
export function selectLifecyclePromptText(
  decision: LifecycleOutreachDecision,
  copy: { withYesterday: string; withContext: string; fresh: string },
  hasRecentHistory: boolean,
): string {
  if (decision.ignoreStaleChatTopics) return copy.fresh;
  if (decision.allowYesterdayReference) return copy.withYesterday;
  if (decision.allowRecentContext && hasRecentHistory) return copy.withContext;
  return copy.fresh;
}
