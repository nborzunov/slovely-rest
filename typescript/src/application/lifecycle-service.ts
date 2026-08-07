import {
  decideLifecycleOutreach,
  LIFECYCLE_FEATURE_KEY,
  type LifecycleOutreachDecision,
} from "../lifecycle-decision.js";
import {
  formatLifecycleOutreachContext,
  lifecycleDayFromPromptType,
  outreachUsesHistoryTopics,
} from "../lifecycle-outreach.js";
import {
  buildLifecyclePackage,
  persistLifecyclePackage,
  selectLifecyclePromptText,
} from "../lifecycle-package.js";
import { isDailyPhraseWindow, localDateInLjubljana, type PhraseService } from "./phrase-service.js";
import type { FeatureRolloutService } from "../platform-services.js";
import { parseLearnerMemory, type StorePort } from "../store.js";
import type { SubscriptionService } from "./subscription-service.js";

const PROMPT_COPY: Record<
  LifecycleOutreachDecision["promptType"],
  { withYesterday: string; withContext: string; fresh: string }
> = {
  day1: {
    withYesterday: "Želiš nadaljevati najin včerajšnji pogovor? Poskusi uporabiti današnjo frazo.",
    withContext: "Želiš nadaljevati najin pogovor? Poskusi uporabiti današnjo frazo.",
    fresh: "Želiš nadaljevati najin pogovor? Poskusi uporabiti današnjo frazo.",
  },
  day2: {
    withYesterday: "",
    withContext: "",
    fresh: "",
  },
  day3: {
    withYesterday: "Želiš malo vaditi? Lahko nadaljujeva tam, kjer sva ostala.",
    withContext: "Želiš malo vaditi? Lahko nadaljujeva tam, kjer sva ostala.",
    fresh: "Želiš malo vaditi? Začniva z nečim preprostim.",
  },
  day7: {
    withYesterday: "Želiš spet malo vaditi? Lahko začneva znova, brez pritiska.",
    withContext: "Želiš spet malo vaditi? Lahko začneva znova, brez pritiska.",
    fresh: "Želiš spet malo vaditi? Lahko začneva znova, brez pritiska.",
  },
  day30: {
    withYesterday:
      "Dolgo sva bila stran — vesel sem, da si tukaj. Želiš začeti znova z nečim lahkim?",
    withContext:
      "Dolgo sva bila stran — vesel sem, da si tukaj. Želiš začeti znova z nečim lahkim?",
    fresh: "Dolgo sva bila stran — vesel sem, da si tukaj. Želiš začeti znova z nečim lahkim?",
  },
};

export class LifecycleService {
  constructor(
    private readonly store: StorePort,
    private readonly phrases: PhraseService,
    private readonly rollouts: FeatureRolloutService,
    private readonly subscriptions: SubscriptionService,
  ) {}

  async deliverMorningOutreach(now = new Date()) {
    if (!isDailyPhraseWindow(now)) {
      return {
        status: "outside_window" as const,
        delivered: 0,
        localDate: localDateInLjubljana(now),
      };
    }
    const localDate = localDateInLjubljana(now);
    const learners = await this.store.listLearnersForLifecycleEvaluation();
    let delivered = 0;
    for (const learner of learners) {
      const created = await this.deliverForLearner(learner.userId, learner.uiLang, localDate, now);
      if (created) delivered += 1;
    }
    const activePhrases = await this.phrases.deliverDailyPhrases(now);
    if (activePhrases.status === "ok") delivered += activePhrases.delivered;
    return { status: "ok" as const, delivered, localDate };
  }

  async deliverForLearner(
    userId: number,
    uiLang: string,
    localDate: string,
    now = new Date(),
  ): Promise<boolean> {
    const existing = await this.store.getLifecyclePackageForLocalDate(userId, localDate);
    if (existing) return false;

    const state = await this.store.getLifecycleState(userId);
    const lastPracticeAt =
      state.lastPracticeAt ?? (await this.store.lastCompletedPracticeAt(userId));
    if (!lastPracticeAt) return false;

    const rollout = await this.rollouts.evaluate(userId, LIFECYCLE_FEATURE_KEY);
    let practiceAvailable = true;
    try {
      await this.subscriptions.assertCanPractice(userId);
    } catch {
      practiceAvailable = false;
    }

    const decision = decideLifecycleOutreach({
      now,
      lastPracticeAt,
      inTreatment: rollout.enabled,
      practiceAvailable,
      day3CooldownUntil: state.day3CooldownUntil,
      day7CooldownUntil: state.day7CooldownUntil,
      promptsSentThisEpisode: state.promptsSentThisEpisode,
    });
    if (decision.kind !== "outreach") return false;

    const settings = await this.store.getSettings(userId);
    const memory = parseLearnerMemory(settings.learnerMemory);
    const day = lifecycleDayFromPromptType(decision.promptType);
    const outreachContext = formatLifecycleOutreachContext({ day, memory, now });
    const forceGeneric = decision.ignoreStaleChatTopics || !outreachUsesHistoryTopics(day);

    const existingPhrase = await this.store.getLearnerPhraseForLocalDate(userId, localDate);
    const phrase =
      existingPhrase ??
      (await this.phrases.selectForLearner(userId, localDate, {
        forceGeneric,
        ...(forceGeneric ? {} : { personalizationContext: outreachContext }),
      }));

    const history =
      decision.allowRecentContext && !decision.ignoreStaleChatTopics
        ? await this.store.getHistory(userId)
        : [];
    const promptText = selectLifecyclePromptText(
      decision,
      PROMPT_COPY[decision.promptType],
      history.length > 0,
    );
    const premium =
      decision.includePremiumCard && decision.promptType === "day7"
        ? await this.subscriptions.premiumCard(userId, { retentionOfferTrigger: "day_7" })
        : decision.includePremiumCard
          ? await this.subscriptions.premiumCard(userId)
          : { message: "", checkoutUrl: null as string | null };
    const pkg = buildLifecyclePackage(decision, {
      phraseText: phrase.phraseText,
      translation: phrase.translation ?? "",
      examples: (phrase.examples as string[] | null) ?? [],
      promptText,
      premiumCardText: premium.message,
      checkoutUrl: premium.checkoutUrl,
      uiLang,
      phraseId: phrase.id,
    });
    const result = await persistLifecyclePackage(this.store, {
      userId,
      localDate,
      decision,
      pkg,
    });
    return result.created;
  }
}
