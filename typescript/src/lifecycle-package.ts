import type { LifecycleOutreachDecision, LifecyclePromptType } from "./lifecycle-decision.js";
import { formatDailyPhraseCard } from "./phrase-service.js";
import type { Store } from "./store.js";

export type LifecyclePackageContent = {
  phraseText: string;
  translation: string;
  examples: string[];
  promptText: string;
  premiumCardText: string;
  uiLang: string;
};

export type LifecycleBubble = {
  kind: "phrase" | "prompt" | "premium_card";
  text: string;
  notify: boolean;
  modality: "text";
  phrase_id?: number;
};

export type LifecyclePackage = {
  modality: "text";
  bubbles: LifecycleBubble[];
};

export function buildLifecyclePackage(
  decision: LifecycleOutreachDecision,
  content: LifecyclePackageContent & { phraseId?: number },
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
    });
  }

  return { modality: "text", bubbles };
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
