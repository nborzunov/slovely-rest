import type { StorePort } from "../../store.js";
import { pronounsInstruction } from "./shared.js";

const CORRECTION_HISTORY_ITEMS = 4;
const CORRECTION_HISTORY_ENTRY_CHARS = 500;
const CORRECTION_PREVIOUS_ASSISTANT_CHARS = 700;

function compactPromptText(value: string, maxChars: number): string {
  const compacted = value.trim().replaceAll(/\s+/g, " ");
  if (compacted.length <= maxChars) return compacted;
  return `${compacted.slice(0, maxChars - 3).trimEnd()}...`;
}

export function correctionPrompt(
  template: string,
  input: {
    text: string;
    inputSource: "text" | "voice";
    settings: Awaited<ReturnType<StorePort["getSettings"]>>;
    history: Array<{ role: string; content: string }>;
  },
): string {
  let previousAssistantIndex = -1;
  for (let index = input.history.length - 1; index >= 0; index -= 1) {
    if (input.history[index]?.role === "assistant") {
      previousAssistantIndex = index;
      break;
    }
  }
  const previousAssistant =
    previousAssistantIndex >= 0 ? input.history[previousAssistantIndex]?.content : undefined;
  const contextHistory =
    previousAssistantIndex >= 0 ? input.history.slice(0, previousAssistantIndex) : input.history;
  const recentHistory = contextHistory.slice(-CORRECTION_HISTORY_ITEMS);
  const conversationHistory = recentHistory.length
    ? recentHistory
        .map((item) => `${item.role === "assistant" ? "ASSISTANT" : "LEARNER"}: ${item.content}`)
        .map((line) => compactPromptText(line, CORRECTION_HISTORY_ENTRY_CHARS))
        .join("\n")
    : "(no previous conversation)";
  const punctuationRules =
    input.inputSource === "voice"
      ? "- Input is speech-to-text. Do not flag punctuation or capitalization."
      : "- This is conversational chat. Do not flag optional terminal punctuation or capitalization.";
  const sttRules =
    input.inputSource === "voice"
      ? "- Do not flag a plausibly misheard word unless it clearly changes meaning in context.\n- Never make pronunciation, intonation, acoustic fluency, speaking-speed, pause, or STT-confidence claims."
      : "";
  const explanationLanguage = input.settings.explanationsInYourLanguage
    ? input.settings.explanationLang
    : "sl";
  return template
    .replaceAll("{level}", input.settings.level)
    .replaceAll("{corrections_mode}", "comprehensive")
    .replaceAll("{explanation_lang}", explanationLanguage)
    .replaceAll("{punctuation_rules}", punctuationRules)
    .replaceAll("{stt_guard_rules}", sttRules)
    .replaceAll("{pronouns_instruction}", pronounsInstruction(input.settings.pronouns))
    .replaceAll(
      "{previous_assistant_message}",
      previousAssistant
        ? compactPromptText(previousAssistant, CORRECTION_PREVIOUS_ASSISTANT_CHARS)
        : "(none)",
    )
    .replaceAll("{conversation_history}", conversationHistory);
}
